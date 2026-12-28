import { useRef } from 'react';
import type { FrameProps, ReaderMessage } from '../../utils/billReaderPage';

type ReaderWindow = Window & {
  readBill: (data: string, small: boolean, pass: number) => void;
  reportBill: (message: ReaderMessage) => void;
};

export function BillReaderFrame({ html, data, wantSmall, onMessage }: FrameProps) {
  const started = useRef(false);
  return (
    <iframe
      title="Bill reader"
      hidden
      srcDoc={html}
      onLoad={event => {
        if (started.current) return;
        started.current = true;
        const reader = event.currentTarget.contentWindow as ReaderWindow;
        if (!reader?.readBill) {
          onMessage({ error: 'READER_FAILED' });
          return;
        }
        reader.reportBill = message => {
          if (onMessage(message)) reader.readBill('', false, 2);
        };
        reader.readBill(data, wantSmall, 1);
      }}
    />
  );
}
