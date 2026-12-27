import { useEffect, useState } from 'react';
import Modal from 'components/Modal';
import { describeEnvironment } from 'utils/attention-mode';
import StyledWrapper from './StyledWrapper';

const CONFIRMATION_WORD = 'confirmar';

const ConfirmDialog = ({ request, waitingCount, onRespond }) => {
  const [confirmation, setConfirmation] = useState('');
  const isConfirmed = confirmation === CONFIRMATION_WORD;

  return (
    <Modal
      size="lg"
      title={`Confirm request · ${request.collectionName}`}
      confirmText="Send"
      cancelText="Don't send"
      confirmDisabled={!isConfirmed}
      handleConfirm={() => isConfirmed && onRespond(confirmation)}
      handleCancel={() => onRespond(null)}
      disableCloseOnOutsideClick
      dataTestId="attention-confirm-modal"
    >
      <StyledWrapper>
        <div className="reason" data-testid="attention-confirm-reason">
          Attention Mode is on for {request.environmentName ? `the environment ${describeEnvironment(request.environmentName, request.markedBy)}` : 'this collection'}.
          {waitingCount > 0 && ` ${waitingCount} more waiting.`}
        </div>

        <div className="target" data-testid="attention-confirm-url">
          <span className="method">{request.method}</span> {request.url}
        </div>

        <div className="section-title">Headers</div>
        <pre data-testid="attention-confirm-headers">
          {request.headers.map(({ name, value }) => `${name}: ${value}`).join('\n') || 'No headers'}
        </pre>
        {request.authNote && (
          <div className="reason" data-testid="attention-confirm-auth-note">
            {request.authNote} credentials are added while sending.
          </div>
        )}

        <div className="section-title">Body</div>
        <pre data-testid="attention-confirm-body">{request.body || 'No body'}</pre>

        <label className="section-title" htmlFor="attention-confirm-input">
          Type "{CONFIRMATION_WORD}" to send
        </label>
        <input
          id="attention-confirm-input"
          className="textbox w-full"
          type="text"
          autoComplete="off"
          autoCorrect="off"
          spellCheck="false"
          autoFocus
          value={confirmation}
          onChange={(e) => setConfirmation(e.target.value)}
          data-testid="attention-confirm-input"
        />
      </StyledWrapper>
    </Modal>
  );
};

const AttentionConfirm = () => {
  // Requests can be sent in parallel; they are confirmed one at a time
  const [queue, setQueue] = useState([]);
  const [current, ...waiting] = queue;

  const removeFromQueue = (id) => setQueue((items) => items.filter((item) => item.id !== id));

  useEffect(() => {
    const removeConfirmListener = window.ipcRenderer.on('main:attention-confirm', (request) => {
      setQueue((items) => [...items, request]);
    });
    const removeWithdrawnListener = window.ipcRenderer.on('main:attention-confirm-withdrawn', ({ id }) => {
      removeFromQueue(id);
    });

    return () => {
      removeConfirmListener();
      removeWithdrawnListener();
    };
  }, []);

  if (!current) return null;

  const handleRespond = (confirmation) => {
    window.ipcRenderer.invoke('renderer:attention-response', { id: current.id, confirmation });
    removeFromQueue(current.id);
  };

  return <ConfirmDialog key={current.id} request={current} waitingCount={waiting.length} onRespond={handleRespond} />;
};

export default AttentionConfirm;
