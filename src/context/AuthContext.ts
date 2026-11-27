import { createContext } from 'react';
import { User } from '../firebase/auth';

export const AuthContext = createContext<{
  user: User | null;
  setUser: (user: User | null) => void;
}>({
  user: null,
  setUser: () => {},
});
