import { Modal, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { SERVICE_GROUP, STOCK_GROUPS } from '../../utils/stock';
import { stockStyles as s } from './stockStyles';

interface Props {
  count: number;
  onClose: () => void;
  onPick: (group: string) => void;
}

/** Pick the group for the ticked items. */
export function MoveGroupModal({ count, onClose, onPick }: Props) {
  const { colors } = useTheme();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}>
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <View style={[s.modalContent, { backgroundColor: colors.surface }]}>
          <Text style={[s.modalTitle, { color: colors.text }]}>
            Move {count} item{count === 1 ? '' : 's'} to
          </Text>
          <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
            Services have a price but no stock. Moving out of Services makes them stock items again.
          </Text>
          <ScrollView contentContainerStyle={{ gap: 8 }} showsVerticalScrollIndicator={false}>
            {STOCK_GROUPS.map((g) => (
              <TouchableOpacity
                key={g}
                onPress={() => onPick(g)}
                style={{
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.card,
                  borderRadius: 10,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                }}
              >
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  {g}
                  {g === SERVICE_GROUP ? <Text style={{ fontSize: 12, color: colors.textSecondary, fontWeight: '400' }}>  (no stock)</Text> : null}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <View style={s.buttons}>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
              <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}
