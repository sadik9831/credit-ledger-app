import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { SheetContent } from '../SheetContent';
import { HOSE_BRAND, HOSE_GROUP } from '../../utils/stock';
import { NewGroupInput } from './NewGroupInput';
import { stockStyles as s } from './stockStyles';

interface Props {
  count: number;
  /** Every group, the user's own ones too */
  groups: string[];
  onClose: () => void;
  onPick: (group: string) => void;
}

/** Pick the group for the ticked items. */
export function MoveGroupModal({ count, groups, onClose, onPick }: Props) {
  const { colors } = useTheme();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[s.modalOverlay, { backgroundColor: colors.modalOverlay }]}
      >
        <Pressable style={s.modalBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <SheetContent>
          <Text style={[s.modalTitle, { color: colors.text }]}>
            Move {count} item{count === 1 ? '' : 's'} to
          </Text>
          <Text style={[s.modalSubtitle, { color: colors.textSecondary }]}>
            {`Hoses without a brand get the brand ${HOSE_BRAND}.`}
          </Text>
          <ScrollView contentContainerStyle={{ gap: 8 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {groups.map((g) => (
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
                  {g === HOSE_GROUP ? <Text style={{ fontSize: 12, color: colors.textSecondary, fontWeight: '400' }}>{`  (brand ${HOSE_BRAND})`}</Text> : null}
                </Text>
              </TouchableOpacity>
            ))}
            <NewGroupInput look="row" groups={groups} onAdd={onPick} />
          </ScrollView>
          <View style={s.buttons}>
            <TouchableOpacity style={[s.button, { backgroundColor: colors.surfaceSecondary }]} onPress={onClose}>
              <Text style={[s.buttonText, { color: colors.text }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </SheetContent>
      </KeyboardAvoidingView>
    </Modal>
  );
}
