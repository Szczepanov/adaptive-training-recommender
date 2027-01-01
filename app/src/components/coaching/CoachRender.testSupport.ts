/**
 * A tiny hook-capable renderer for the coaching component tests: the repository has no DOM
 * test library. Function components are expanded by hand with per-position hook state, so
 * effects run and handlers can be invoked. Use with
 * `vi.mock('react', async original => coachReactMock(await original()))`.
 */
import type * as ReactTypes from 'react';
import type { ReactElement, ReactNode } from 'react';

// No value import from React: this module is loaded while React itself is being mocked.
const isElement = (node: unknown): node is ReactElement => typeof node === 'object' && node !== null && '$$typeof' in node && 'props' in node;

interface Instance { slots: unknown[]; effects: Array<{ deps?: readonly unknown[]; cleanup?: void | (() => void) }> }

const state = {
    current: null as Instance | null,
    cursor: 0,
    effectCursor: 0,
    dirty: false,
    pending: [] as Array<() => void>,
};

const changed = (before: readonly unknown[] | undefined, after: readonly unknown[] | undefined): boolean =>
    !before || !after || before.length !== after.length || after.some((value, index) => !Object.is(value, before[index]));

function memoSlot<T>(create: () => T, deps: readonly unknown[] | undefined): T {
    const instance = state.current!;
    const index = state.cursor++;
    const slot = instance.slots[index] as { deps?: readonly unknown[]; value: T } | undefined;
    if (slot && !changed(slot.deps, deps)) return slot.value;
    const value = create();
    instance.slots[index] = { deps, value };
    return value;
}

export function coachReactMock(actual: typeof ReactTypes) {
    return {
        ...actual,
        useState(initial: unknown) {
            const instance = state.current!;
            const index = state.cursor++;
            if (!(index in instance.slots)) instance.slots[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
            const set = (next: unknown) => {
                const value = typeof next === 'function' ? (next as (previous: unknown) => unknown)(instance.slots[index]) : next;
                if (Object.is(value, instance.slots[index])) return;
                instance.slots[index] = value;
                state.dirty = true;
            };
            return [instance.slots[index], set];
        },
        useRef: (initial: unknown) => memoSlot(() => ({ current: initial }), []),
        useId: () => memoSlot(() => `id-${Math.random().toString(36).slice(2)}`, []),
        useMemo: (create: () => unknown, deps?: readonly unknown[]) => memoSlot(create, deps),
        useCallback: (callback: unknown, deps?: readonly unknown[]) => memoSlot(() => callback, deps),
        useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
            const instance = state.current!;
            const index = state.effectCursor++;
            const previous = instance.effects[index];
            if (previous && !changed(previous.deps, deps)) return;
            state.pending.push(() => {
                previous?.cleanup?.();
                instance.effects[index] = { deps, cleanup: effect() };
            });
        },
    };
}

export interface CoachNode { type: string; props: Record<string, unknown>; children: Array<CoachNode | string> }

export function coachText(node: CoachNode | string): string {
    return typeof node === 'string' ? node : node.children.map(coachText).join('');
}

function walk(nodes: Array<CoachNode | string>, out: CoachNode[] = []): CoachNode[] {
    for (const node of nodes) {
        if (typeof node === 'string') continue;
        out.push(node);
        walk(node.children, out);
    }
    return out;
}

export async function coachMount(element: ReactElement) {
    const instances = new Map<string, Instance>();
    let tree: Array<CoachNode | string> = [];

    function expand(node: ReactNode, path: string, seen: Set<string>): Array<CoachNode | string> {
        if (node === null || node === undefined || typeof node === 'boolean') return [];
        if (typeof node === 'string' || typeof node === 'number') return [String(node)];
        if (Array.isArray(node)) return node.flatMap((child, index) => expand(child, `${path}.${isElement(child) && child.key !== null ? child.key : index}`, seen));
        if (!isElement(node)) return [];
        const { type, props, key } = node as ReactElement<Record<string, unknown>>;
        if (typeof type === 'string') {
            return [{ type, props, children: expand(props.children as ReactNode, `${path}/${type}`, seen) }];
        }
        let component: unknown = type;
        const lazy = type as unknown as { _init?: (payload: unknown) => unknown; _payload?: unknown };
        if (lazy._init) {
            try {
                component = lazy._init(lazy._payload);
            } catch (pending) {
                void Promise.resolve(pending).then(() => { state.dirty = true; });
                return [];
            }
        }
        if (typeof component !== 'function') return expand(props.children as ReactNode, path, seen);
        const id = `${path}/${(component as { name?: string }).name}#${key ?? ''}`;
        seen.add(id);
        const instance = instances.get(id) ?? { slots: [], effects: [] };
        instances.set(id, instance);
        state.current = instance;
        state.cursor = 0;
        state.effectCursor = 0;
        const output = (component as (p: unknown) => ReactNode)(props);
        return expand(output, id, seen);
    }

    function cleanup(id: string) {
        instances.get(id)?.effects.forEach(effect => effect.cleanup?.());
        instances.delete(id);
    }

    function render() {
        state.dirty = false;
        const seen = new Set<string>();
        tree = expand(element, 'root', seen);
        [...instances.keys()].filter(id => !seen.has(id)).forEach(cleanup);
        state.pending.splice(0).forEach(run => run());
    }

    async function flush() {
        for (let round = 0; round < 30; round += 1) {
            await new Promise(resolve => setTimeout(resolve, 0));
            if (state.dirty) render();
        }
    }

    render();
    await flush();

    const all = (type: string) => walk(tree).filter(node => node.type === type);
    const label = (node: CoachNode) => (node.props['aria-label'] as string | undefined) ?? coachText(node).trim();
    const button = (name: string | RegExp) => all('button').find(node => typeof name === 'string' ? label(node) === name : name.test(label(node)));

    return {
        text: () => tree.map(coachText).join(''),
        all,
        button,
        /** The input, select or textarea wrapped by the label with this text. */
        field(name: string | RegExp): CoachNode | undefined {
            const owner = all('label').find(node => typeof name === 'string' ? coachText(node).trim().startsWith(name) : name.test(coachText(node)));
            return owner && walk(owner.children).find(node => ['input', 'select', 'textarea'].includes(node.type));
        },
        async click(name: string | RegExp) {
            const target = button(name);
            if (!target) throw new Error(`No button ${String(name)}`);
            if (target.props.disabled) throw new Error(`Button ${String(name)} is disabled`);
            (target.props.onClick as ((event: unknown) => void) | undefined)?.({ preventDefault() {}, stopPropagation() {} });
            await flush();
        },
        async change(target: CoachNode | undefined, value: string | boolean) {
            if (!target) throw new Error('No field');
            const event = { target: { value, checked: value }, currentTarget: { value, checked: value } };
            (target.props.onChange as (event: unknown) => void)(event);
            await flush();
        },
        async submit(index = 0) {
            (all('form')[index].props.onSubmit as (event: unknown) => void)({ preventDefault() {} });
            await flush();
        },
        flush,
        unmount() { [...instances.keys()].forEach(cleanup); },
    };
}
