import { useState } from 'react';
import { CoachConfirmDialog } from './coaching/CoachConfirmDialog';

interface RecoveryActionProps {
  label: string;
  /** What is lost and what stays, asked before anything happens. */
  question: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}

/** A confirmed way out of stored data the app cannot read, which no other control can change. */
export function RecoveryAction({ label, question, confirmLabel, onConfirm }: RecoveryActionProps) {
  const [step, setStep] = useState<'idle' | 'asking' | 'saving' | 'failed'>('idle');

  const confirm = async () => {
    setStep('saving');
    try {
      await onConfirm();
      setStep('idle');
    } catch {
      setStep('failed');
    }
  };

  return (
    <>
      <button type="button" className="coach-button" disabled={step === 'saving'} onClick={() => setStep('asking')}>{label}</button>
      {step === 'failed' && <span role="alert">That did not work. Check your connection and try again.</span>}
      {step === 'asking' && (
        <CoachConfirmDialog title={label} message={question} confirmLabel={confirmLabel}
          onCancel={() => setStep('idle')} onConfirm={() => void confirm()} />
      )}
    </>
  );
}
