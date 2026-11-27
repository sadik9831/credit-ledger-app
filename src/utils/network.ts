import { useNetworkState } from 'expo-network';

/**
 * True when the phone has no usable internet connection.
 * While the state is still unknown (first moments after opening) it is treated as online.
 */
export function useIsOffline(): boolean {
  const state = useNetworkState();
  return state.isConnected === false || state.isInternetReachable === false;
}
