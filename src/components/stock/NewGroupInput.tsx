import { useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { MAX_GROUP_NAME, matchGroupName, tidyGroupName } from '../../utils/stock';
import { showMessage } from '../../utils/dialogs';
import { stockStyles as s } from './stockStyles';

interface Props {
  /** The groups there are: a typed name that is one of them (any case) picks that one */
  groups: string[];
  onAdd: (group: string) => void;
  /** A chip in a row of group chips, or a full-width row in a list of groups */
  look?: 'chip' | 'row';
}

/** "＋ New group": opens a box to type a group name. */
export function NewGroupInput({ groups, onAdd, look = 'chip' }: Props) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');

  const close = () => {
    setOpen(false);
    setName('');
  };
  const add = () => {
    const tidy = tidyGroupName(name);
    if (!tidy) {
      showMessage('Group name', 'Type a name for the group, e.g. Pumps.');
      return;
    }
    onAdd(matchGroupName(tidy, groups));
    close();
  };

  if (!open) {
    return (
      <TouchableOpacity
        onPress={() => setOpen(true)}
        accessibilityLabel="New group"
        style={
          look === 'chip'
            ? [s.chip, { backgroundColor: colors.surface, borderColor: colors.primary, borderStyle: 'dashed' }]
            : {
                borderWidth: 1,
                borderStyle: 'dashed',
                borderColor: colors.primary,
                borderRadius: 10,
                paddingHorizontal: 14,
                paddingVertical: 12,
              }
        }
      >
        <Text style={look === 'chip' ? [s.chipText, { color: colors.primary, fontWeight: '700' }] : { fontSize: 15, fontWeight: '700', color: colors.primary }}>
          ＋ New group
        </Text>
      </TouchableOpacity>
    );
  }

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexBasis: '100%', width: '100%' }}>
      <TextInput
        autoFocus
        style={[s.input, { flex: 1, marginBottom: 0, backgroundColor: colors.inputBg, borderColor: colors.primary, color: colors.text }]}
        placeholder="Group name, e.g. Pumps"
        placeholderTextColor="#999"
        value={name}
        onChangeText={setName}
        onSubmitEditing={add}
        maxLength={MAX_GROUP_NAME}
        returnKeyType="done"
        accessibilityLabel="New group name"
      />
      <TouchableOpacity
        onPress={add}
        style={{ backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 }}
      >
        <Text style={{ color: '#fff', fontWeight: '700' }}>Add</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={close} accessibilityLabel="Cancel new group" style={{ paddingHorizontal: 8, paddingVertical: 10 }}>
        <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>✕</Text>
      </TouchableOpacity>
    </View>
  );
}
