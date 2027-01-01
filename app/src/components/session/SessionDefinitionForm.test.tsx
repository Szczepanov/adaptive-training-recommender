import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialBlocks, SessionDefinitionForm, type SessionDefinitionFields } from './SessionDefinitionForm';

const value: SessionDefinitionFields = {
    title: 'Synthetic strength', summary: 'Keep it easy', modality: 'strength', durationMin: 40, blocks: initialBlocks(),
};

describe('SessionDefinitionForm', () => {
    it('renders the given values and starts a session with one movement', () => {
        const html = renderToStaticMarkup(<SessionDefinitionForm value={value} onChange={vi.fn()} />);

        expect(html).toContain('value="Synthetic strength"');
        expect(html).toContain('Keep it easy');
        expect(html).toContain('id="session-modality"');
        expect(html).toContain('aria-label="Movement 1 name"');
        expect(html).toContain('Rest (sec)');
    });

    it('leaves modality and duration out when the caller asks for them itself', () => {
        const html = renderToStaticMarkup(<SessionDefinitionForm value={value} onChange={vi.fn()} showSessionMeta={false} />);

        expect(html).not.toContain('session-modality');
        expect(html).not.toContain('session-duration');
        expect(html).toContain('id="session-title"');
    });
});
