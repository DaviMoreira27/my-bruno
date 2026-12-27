import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';
import themes from 'themes/index';
import AttentionConfirm from './index';

const listeners = {};
const invoke = jest.fn();

const ask = (request) =>
  act(() => listeners['main:attention-confirm']({
    collectionName: 'api',
    method: 'POST',
    url: 'http://localhost/orders',
    headers: [{ name: 'x-token', value: 'abc' }],
    body: '{"n":1}',
    ...request
  }));

const typeWord = (value) => fireEvent.change(screen.getByTestId('attention-confirm-input'), { target: { value } });

describe('AttentionConfirm', () => {
  const originalIpcRenderer = window.ipcRenderer;

  beforeEach(() => {
    invoke.mockClear();
    window.ipcRenderer = {
      invoke,
      on: (channel, listener) => {
        listeners[channel] = listener;
        return () => delete listeners[channel];
      }
    };
    render(<ThemeProvider theme={themes.light}><AttentionConfirm /></ThemeProvider>);
  });

  afterEach(() => {
    window.ipcRenderer = originalIpcRenderer;
  });

  it('shows what is about to be sent and why it asks', () => {
    ask({ id: '1', environmentName: 'production', authNote: 'Digest' });

    expect(screen.getByTestId('attention-confirm-url')).toHaveTextContent('POST http://localhost/orders');
    expect(screen.getByTestId('attention-confirm-headers')).toHaveTextContent('x-token: abc');
    expect(screen.getByTestId('attention-confirm-body')).toHaveTextContent('{"n":1}');
    expect(screen.getByTestId('attention-confirm-reason')).toHaveTextContent('environment "production"');
    expect(screen.getByTestId('attention-confirm-auth-note')).toHaveTextContent('Digest');
  });

  it('sends only after the exact word is typed', () => {
    ask({ id: '1' });
    const send = screen.getByRole('button', { name: 'Send' });

    typeWord('Confirmar');
    expect(send).toBeDisabled();

    typeWord('confirmar');
    fireEvent.click(send);
    expect(invoke).toHaveBeenCalledWith('renderer:attention-response', { id: '1', confirmation: 'confirmar' });
    expect(screen.queryByTestId('attention-confirm-modal')).not.toBeInTheDocument();
  });

  it('asks for the word again for each waiting request', () => {
    ask({ id: '1' });
    ask({ id: '2', url: 'http://localhost/second' });
    expect(screen.getByTestId('attention-confirm-reason')).toHaveTextContent('1 more waiting');

    typeWord('confirmar');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(screen.getByTestId('attention-confirm-url')).toHaveTextContent('http://localhost/second');
    expect(screen.getByTestId('attention-confirm-input')).toHaveValue('');
  });

  it('closes when the request is cancelled meanwhile', () => {
    ask({ id: '1' });
    act(() => listeners['main:attention-confirm-withdrawn']({ id: '1' }));

    expect(screen.queryByTestId('attention-confirm-modal')).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
});
