import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { betterBillReading, billAddsUp, groupPdfLines, parseBillText, type ParsedBill } from '../../utils/billPdf';
import { readerPage, type ReaderMessage } from '../../utils/billReaderPage';
import { BillReaderFrame } from './BillReaderFrame';

export interface Reading {
  kind: 'pdf' | 'photo';
  data: string;
  smallCopy?: boolean;
}

interface Props {
  reading: Reading;
  onDone: (bill?: ParsedBill, error?: string) => void;
  onSmallCopy: (data: string) => void;
  onScan: (data: string) => void;
  onCancel: () => void;
}

async function loadReader(kind: Reading['kind']) {
  const asset = Asset.fromModule(kind === 'pdf'
    ? require('../../../assets/bill-reader/pdf.html')
    : require('../../../assets/bill-reader/photo.html'));
  // Expo Updates already has both assets locally when the APK launches this update.
  if (Platform.OS === 'web') {
    const response = await fetch(asset.uri);
    if (!response.ok) throw new Error('READER_FAILED');
    return readerPage(await response.text(), kind);
  }
  await asset.downloadAsync();
  if (!asset.localUri) throw new Error('READER_FAILED');
  return readerPage(await new File(asset.localUri).text(), kind);
}

/** One mounted reader per bill, with one deadline across setup and both passes. */
export function BillReader({ reading, onDone, onSmallCopy, onScan, onCancel }: Props) {
  const { colors } = useTheme();
  const { kind, data, smallCopy } = reading;
  const [html, setHtml] = useState('');
  const [status, setStatus] = useState('Opening bill…');
  const [canUseFirst, setCanUseFirst] = useState(false);
  const first = useRef<ParsedBill | undefined>(undefined);
  const finished = useRef(false);
  const finish = (bill?: ParsedBill, error?: string) => {
    if (finished.current) return;
    finished.current = true;
    onDone(bill ?? first.current, error);
  };
  const fail = useEffectEvent((error: string) => finish(undefined, error));

  useEffect(() => {
    let cancelled = false;
    finished.current = false;
    const timer = setTimeout(() => fail('TIMEOUT'), kind === 'photo' ? 60000 : 25000);
    loadReader(kind).then(page => {
      if (cancelled || finished.current) return;
      setHtml(page);
      setStatus(kind === 'pdf' ? 'Reading PDF…' : 'Preparing photo…');
    }).catch(() => {
      if (!cancelled) fail('READER_FAILED');
    });
    return () => {
      cancelled = true;
      finished.current = true;
      clearTimeout(timer);
    };
  }, [kind]);

  const receive = (message: ReaderMessage) => {
    if (finished.current) return false;
    if (message.error) finish(undefined, message.error);
    else if (message.scan && kind === 'pdf') {
      finished.current = true;
      onScan(message.scan);
    } else if (message.small) onSmallCopy(message.small);
    else if (message.progress !== undefined) {
      const stage = kind === 'pdf' ? 'Reading PDF' : first.current ? 'Checking item rows' : 'Reading photo';
      setStatus(`${stage} · ${message.progress}%`);
    } else if (message.pages) {
      let bill: ParsedBill;
      try {
        bill = parseBillText(groupPdfLines(message.pages));
      } catch {
        finish(undefined, 'PARSE_FAILED');
        return false;
      }
      if (kind === 'photo' && message.pass === 1 && !billAddsUp(bill)) {
        first.current = bill;
        setCanUseFirst(bill.hasText);
        setStatus('Checking item rows…');
        return true;
      }
      finish(first.current ? betterBillReading(first.current, bill) : bill);
    }
    return false;
  };

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6 }}>
      {html ? <BillReaderFrame html={html} data={data} wantSmall={!!smallCopy} onMessage={receive} /> : null}
      <Text style={{ flex: 1, color: colors.primary, fontSize: 13, fontWeight: '600' }}>{status}</Text>
      {canUseFirst && (
        <TouchableOpacity accessibilityRole="button" style={{ paddingVertical: 12 }} onPress={() => finish(first.current)}>
          <Text style={{ color: colors.primary, fontWeight: '700' }}>Use first result</Text>
        </TouchableOpacity>
      )}
      <TouchableOpacity
        accessibilityRole="button"
        style={{ paddingVertical: 12 }}
        onPress={() => { finished.current = true; onCancel(); }}
      >
        <Text style={{ color: colors.danger, fontWeight: '700' }}>Cancel</Text>
      </TouchableOpacity>
    </View>
  );
}
