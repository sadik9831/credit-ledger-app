import { useCallback, useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';
import { useFocusEffect } from 'expo-router';

/**
 * The phone's back button / back swipe on this screen (Android): `onBack` closes a page shown
 * inside the screen (an open customer, an item) and returns true; returning false lets the back
 * go to the previous screen.
 */
export function useBackHandler(onBack: () => boolean) {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => latest.current());
      return () => subscription.remove();
    }, [])
  );
}
