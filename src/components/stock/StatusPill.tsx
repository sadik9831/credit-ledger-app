import { Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import type { StockStatus } from '../../utils/stock';
import { stockStyles as s } from './stockStyles';

/** LOW (below minimum), OUT (zero), CHECK (below zero); nothing when stock is fine. */
export function StatusPill({ status }: { status: StockStatus }) {
  const { colors } = useTheme();
  if (status === 'ok' || status === 'service') return null;
  const look =
    status === 'check'
      ? { label: 'CHECK', bg: colors.danger, fg: '#fff' }
      : status === 'low'
        ? { label: 'LOW', bg: colors.dangerBg, fg: colors.danger }
        : { label: 'OUT', bg: colors.surfaceSecondary, fg: colors.textSecondary };
  return (
    <View style={[s.pill, { backgroundColor: look.bg }]}>
      <Text style={[s.pillText, { color: look.fg }]}>{look.label}</Text>
    </View>
  );
}
