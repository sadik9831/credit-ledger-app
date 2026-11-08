import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

// Your Firebase config from omni-project-1
const firebaseConfig = {
  apiKey: "AIzaSyCZS54vxyZWMh8Qu5OVuKABckhofOv5teE",
  authDomain: "omni-project-1.firebaseapp.com",
  projectId: "omni-project-1",
  storageBucket: "omni-project-1.firebasestorage.app",
  messagingSenderId: "273473449991",
  appId: "1:273473449991:web:ec6d6cd53d113f2ec17aa2",
  measurementId: "G-D8K2YDQL93"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
