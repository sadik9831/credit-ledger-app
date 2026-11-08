# Credit Ledger Mobile App - Setup Guide

A React Native mobile app for tracking customer and vendor credit transactions with an integrated invoice system.

## Features

✅ **User Authentication** - Login/Signup with Firebase
✅ **Dashboard** - Overview of all transactions
✅ **Customer Ledger** - Add, view, and manage customers
✅ **Vendor Ledger** - Add, view, and manage vendors
✅ **Invoice Integration** - Launch your invoice system directly from the app
✅ **Real-time Sync** - Firestore integration for live updates

## Prerequisites

- Node.js (v18+)
- npm or yarn
- Expo CLI (`npm install -g expo-cli`)
- Android SDK or iOS development environment (for building)

## Installation

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure Firebase:**
   - Create a Firebase project at https://console.firebase.google.com
   - Get your Firebase config
   - Update `src/firebaseConfig.js` with your credentials:
     ```javascript
     const firebaseConfig = {
       apiKey: "YOUR_API_KEY",
       authDomain: "YOUR_AUTH_DOMAIN",
       projectId: "YOUR_PROJECT_ID",
       storageBucket: "YOUR_STORAGE_BUCKET",
       messagingSenderId: "YOUR_SENDER_ID",
       appId: "YOUR_APP_ID"
     };
     ```

3. **Set up Firestore:**
   - Create a Firestore database in your Firebase project
   - Create these collections:
     - `customers`
     - `vendors`
     - `transactions`

## Running the App

### Development (Expo)
```bash
npm start
```

This will start the Expo dev server. You can then:
- Press `a` for Android (requires Android SDK)
- Press `i` for iOS (macOS only)
- Press `w` for web

### Build for Android
```bash
npm run android
```

### Build for iOS (macOS only)
```bash
npm run ios
```

## Project Structure

```
src/
├── app/
│   ├── _layout.tsx          # Root layout with auth navigation
│   ├── login.tsx            # Login/signup screen
│   └── (tabs)/
│       ├── _layout.tsx      # Tab navigation layout
│       ├── dashboard.tsx    # Main dashboard
│       ├── customers.tsx    # Customer management
│       ├── vendors.tsx      # Vendor management
│       └── settings.tsx     # Settings & logout
├── context/
│   └── AuthContext.ts       # Authentication context
└── firebaseConfig.js        # Firebase configuration
```

## Database Schema

### Customers
```javascript
{
  id: string,
  userId: string,
  name: string,
  email: string,
  phone?: string,
  initialBalance: number,
  createdAt: timestamp
}
```

### Vendors
```javascript
{
  id: string,
  userId: string,
  name: string,
  email: string,
  phone?: string,
  initialBalance: number,
  createdAt: timestamp
}
```

### Transactions
```javascript
{
  id: string,
  userId: string,
  customerId?: string,
  vendorId?: string,
  type: 'customer' | 'vendor',
  amount: number,
  description: string,
  date: timestamp
}
```

## Features Overview

### Dashboard
- View total customers and vendors
- See overall balance summaries
- Quick access to invoice creation system
- Real-time stats updates

### Customers Screen
- Add new customers with contact info
- Set initial balances
- View all customers
- Delete customers
- FAB (+) button to add new customer

### Vendors Screen
- Add new vendors with contact info
- Set initial balances
- View all vendors
- Delete vendors
- FAB (+) button to add new vendor

### Settings
- View logged-in user email
- Logout functionality

### Invoice System
- Press "Create Invoice" button on dashboard
- Opens your invoice system in a webview
- Seamless integration without leaving the app

## Adding New Features

When you want to add new features:

1. **Add a new tab** - Create a new screen in `src/app/(tabs)/`
2. **Add to database** - Extend `src/firebaseConfig.js` if needed
3. **Connect to Firebase** - Use Firestore queries in your screen
4. **Update navigation** - Add to `src/app/(tabs)/_layout.tsx`

## Troubleshooting

### Firebase connection issues
- Verify your API key is correct
- Check Firestore security rules allow read/write
- Ensure user is authenticated

### Module not found errors
- Run `npm install` again
- Clear cache: `npm start -- --clear`

### Build issues
- Run `npx expo-doctor` to diagnose
- Run `npx expo install --fix` to fix dependencies

## Next Steps

1. ✅ Configure Firebase with your credentials
2. ✅ Test login/signup
3. ✅ Add some customers and vendors
4. ✅ Build for Android/iOS when ready

## Support

For issues with:
- **Expo** - https://docs.expo.dev
- **Firebase** - https://firebase.google.com/docs
- **React Native** - https://reactnative.dev/docs/getting-started
