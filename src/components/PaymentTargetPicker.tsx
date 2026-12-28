import { useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { formatDateToDMY } from '../utils/dateFilters';
import type { paymentChoices } from '../utils/ledgerSync';

type Choice = ReturnType<typeof paymentChoices>[number];
const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const label = ({ credit }: Choice) =>
  [credit.txnNo, credit.invoiceNo, money(credit.amount), formatDateToDMY(credit.date)].filter(Boolean).join(' · ');

export function PaymentTargetPicker({ choices, value, amount, onChange }: {
  choices: Choice[];
  value: string | null;
  amount: string;
  onChange: (id: string | null) => void;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(6);
  const selected = choices.find(c => c.credit.id === value);
  const remaining = selected ? Math.round((selected.available - (Number(amount) || 0)) * 100) / 100 : 0;
  const search = query.trim().toLowerCase();
  const matches = expanded && search ? choices.filter(c =>
    [label(c), c.credit.description, c.credit.amount, c.available].join(' ').toLowerCase().includes(search)
  ) : choices;
  const choose = (id: string | null) => {
    onChange(id);
    setExpanded(false);
    setQuery('');
    setLimit(6);
  };
  return (
    <View style={styles.container}>
      <Text style={[styles.title, { color: colors.textSecondary }]}>Apply payment to</Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={[styles.box, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}
      >
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text }]}>
            {selected ? label(selected) : value ? 'Purchase unavailable' : 'Automatic · oldest first'}
          </Text>
          <Text style={[styles.note, { color: remaining < 0 || (value && !selected) ? colors.danger : colors.textSecondary }]}>
            {selected
              ? selected.held ? 'On hold · existing payment only'
                : remaining < 0 ? `Enter up to ${money(selected.available)} for this purchase`
                : `${money(selected.available)} due · ${money(remaining)} left after payment`
              : value ? 'Choose another purchase or Automatic'
              : choices.length ? 'Held purchases are skipped' : 'No open purchases. This will be an advance.'}
          </Text>
        </View>
        <Text style={[styles.title, { color: colors.primary }]}>{expanded ? 'Close' : value ? 'Change' : 'Choose'}</Text>
      </TouchableOpacity>
      {expanded && (
        <>
          {choices.length > 6 && (
            <TextInput
              style={[styles.search, { color: colors.text, borderColor: colors.border }]}
              placeholder="Find by CTN, bill, amount or description"
              placeholderTextColor={colors.textSecondary}
              value={query}
              onChangeText={text => { setQuery(text); setLimit(6); }}
            />
          )}
          <TouchableOpacity style={styles.row} onPress={() => choose(null)}>
            <Text style={[styles.title, { color: colors.primary }]}>Automatic · oldest first</Text>
          </TouchableOpacity>
          {matches.slice(0, limit).map(c => (
            <TouchableOpacity
              key={c.credit.id}
              onPress={() => choose(c.credit.id)}
              style={[styles.row, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border }]}
            >
              <Text style={[styles.title, { color: colors.text }]}>{label(c)}</Text>
              <Text style={[styles.note, { color: colors.textSecondary }]} numberOfLines={2}>
                {money(c.available)} {c.held ? 'already applied · on hold' : 'due'} · {c.credit.description}
              </Text>
            </TouchableOpacity>
          ))}
          {search && !matches.length && <Text style={{ color: colors.textSecondary }}>No matching purchases</Text>}
          {matches.length > limit && (
            <TouchableOpacity style={styles.row} onPress={() => setLimit(limit + 10)}>
              <Text style={[styles.title, { color: colors.primary }]}>Show more purchases</Text>
            </TouchableOpacity>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginBottom: 12, gap: 5 },
  box: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderWidth: 1, borderRadius: 9 },
  row: { paddingVertical: 10, paddingHorizontal: 6 },
  title: { fontSize: 13, fontWeight: '700' },
  note: { fontSize: 12, marginTop: 3 },
  search: { fontSize: 14, borderWidth: 1, borderRadius: 8, padding: 10 },
});
