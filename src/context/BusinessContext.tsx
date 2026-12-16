import React, { createContext, useContext, useState, useEffect } from 'react';
import { db } from '../firebaseConfig';
import { doc, setDoc, onSnapshot } from '../firebase/firestore';
import { AuthContext } from './AuthContext';
import { saveInBackground } from '../utils/offlineWrites';

export interface BusinessProfile {
  businessName: string;
  ownerName: string;
  phone: string;
  address: string;
  upiId: string;
  /** PhonePe / Google Pay number mentioned in payment reminders */
  paymentNumber: string;
  gstNumber: string;
  currencySymbol: string;
  /** Stock groups the user made (kept even while no item is in them) */
  stockGroups?: string[];
}

const defaultProfile: BusinessProfile = {
  businessName: 'My Business',
  ownerName: '',
  phone: '',
  address: '',
  upiId: '',
  paymentNumber: '',
  gstNumber: '',
  currencySymbol: '₹',
};

interface BusinessContextType {
  profile: BusinessProfile;
  loading: boolean;
  updateProfile: (updates: Partial<BusinessProfile>) => Promise<void>;
}

const BusinessContext = createContext<BusinessContextType>({
  profile: defaultProfile,
  loading: false,
  updateProfile: async () => {},
});

export function BusinessProvider({ children }: { children: React.ReactNode }) {
  const { user } = useContext(AuthContext);
  const [profile, setProfile] = useState<BusinessProfile>(defaultProfile);
  const [loading, setLoading] = useState(Boolean(user));

  useEffect(() => {
    if (!user) return;

    const docRef = doc(db, 'user_profiles', user.uid);
    const unsubscribe = onSnapshot(
      docRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data() as Partial<BusinessProfile>;
          setProfile({
            ...defaultProfile,
            ...data,
          });
        } else {
          // Try fallback default using user email prefix
          const defaultName = user.email ? `${user.email.split('@')[0]}'s Business` : 'My Business';
          setProfile({
            ...defaultProfile,
            businessName: defaultName,
            ownerName: user.displayName || '',
          });
        }
        setLoading(false);
      },
      (error) => {
        console.warn('Could not load user profile from Firestore:', error);
        setLoading(false);
      }
    );

    return unsubscribe;
  }, [user]);

  const activeProfile = user ? profile : defaultProfile;

  const updateProfile = async (updates: Partial<BusinessProfile>) => {
    const updated = { ...activeProfile, ...updates };
    setProfile(updated);

    if (user) {
      // Not awaited: offline the profile is stored on the phone at once and uploaded later
      const docRef = doc(db, 'user_profiles', user.uid);
      saveInBackground(setDoc(docRef, updated, { merge: true }), 'business profile');
    }
  };

  return (
    <BusinessContext.Provider value={{ profile: activeProfile, loading, updateProfile }}>
      {children}
    </BusinessContext.Provider>
  );
}

export function useBusiness() {
  return useContext(BusinessContext);
}
