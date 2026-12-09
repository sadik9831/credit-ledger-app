import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

export type PaidStatus = 'pending' | 'partial' | 'cleared';

/** A credit / purchase bill: nothing paid yet, part paid, or fully paid */
export function paidStatus(amount: number, remaining: number | undefined): PaidStatus {
  const total = Number(amount) || 0;
  const left = remaining === undefined ? total : Number(remaining) || 0;
  if (left <= 0.005) return 'cleared';
  if (left < total - 0.005) return 'partial';
  return 'pending';
}

const COLORS: Record<PaidStatus, { dot: string; light: { bg: string; text: string }; dark: { bg: string; text: string } }> = {
  pending: { dot: '#DC2626', light: { bg: '#FEE2E2', text: '#B91C1C' }, dark: { bg: '#450A0A', text: '#FCA5A5' } },
  partial: { dot: '#EAB308', light: { bg: '#FEF9C3', text: '#854D0E' }, dark: { bg: '#422006', text: '#FDE047' } },
  cleared: { dot: '#16A34A', light: { bg: '#DCFCE7', text: '#15803D' }, dark: { bg: '#052E16', text: '#86EFAC' } },
};

/**
 * 🔴 Pending · 🟡 Partial · ₹400 left · 🟢 Cleared — shown on each credit / purchase bill row,
 * so what is still to be paid stands out.
 */
export function PaidStatusBadge({ amount, remaining, isDark }: { amount: number; remaining: number | undefined; isDark: boolean }) {
  const status = paidStatus(amount, remaining);
  const palette = COLORS[status];
  const tone = isDark ? palette.dark : palette.light;
  const left = Math.max(0, Number(remaining) || 0);
  const label =
    status === 'cleared' ? 'Cleared' : status === 'partial' ? `Partial · ₹${left.toLocaleString('en-IN')} left` : 'Pending';
  return (
    <View
      style={[styles.badge, { backgroundColor: tone.bg }]}
      accessibilityLabel={`Status: ${label}`}
    >
      <View style={[styles.dot, { backgroundColor: palette.dot }]} />
      <Text style={[styles.text, { color: tone.text }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-end',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    marginTop: 4,
    gap: 5,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  text: {
    fontSize: 11,
    fontWeight: '700',
  },
});
