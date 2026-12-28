import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Drawer } from 'expo-router/drawer';
import { useContext, useState, useEffect } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { signOut } from '../../firebase/auth';
import { auth } from '../../firebaseConfig';
import { router } from 'expo-router';
import { useLedgerSync } from '../../utils/useLedgerSync';
import { useStockSync } from '../../utils/useStockSync';
import { useBinCleanup } from '../../utils/recycleBin';
import { OfflineChip } from '../../components/OfflineChip';
import { Image } from 'expo-image';

// Reference to the drawer navigation object
const drawerNavRef: { current: any } = { current: null };

const openAppDrawer = () => {
  if (drawerNavRef.current?.openDrawer) {
    drawerNavRef.current.openDrawer();
  }
};

function CustomDrawerContent(props: any) {
  const { user } = useContext(AuthContext);
  const { colors } = useTheme();

  useEffect(() => {
    drawerNavRef.current = props.navigation;
  }, [props.navigation]);

  const handleLogout = async () => {
    try {
      await signOut(auth);
      router.replace('/login');
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  const currentRoute = props.state.routes[props.state.index]?.name;

  const navItems = [
    { name: 'dashboard', label: 'Dashboard', icon: '📊' },
    { name: 'customers', label: 'Customers', icon: '👥' },
    { name: 'vendors', label: 'Vendors', icon: '🏢' },
    { name: 'stock', label: 'Stock', icon: '📦' },
    { name: 'gst-invoice', label: 'GST Invoice', icon: '🧾' },
    { name: 'reports', label: 'Reports', icon: '📈' },
    { name: 'recycle-bin', label: 'Recycle Bin', icon: '🗑️' },
    { name: 'settings', label: 'Settings', icon: '⚙️' },
  ];

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={[styles.drawerContainer, { backgroundColor: colors.background }]}>
      <ScrollView style={styles.drawerContent}>
        {/* Header */}
        <View style={[styles.drawerHeader, { borderBottomColor: colors.border }]}>
          <View style={styles.brandRow}>
            <Image source={require('../../../assets/images/icon.png')} style={styles.brandLogo} contentFit="cover" />
            <Text style={[styles.appName, { color: colors.primary }]}>Credit Ledger</Text>
          </View>
          <Text style={[styles.userEmail, { color: colors.textSecondary }]}>{user?.email}</Text>
        </View>

        {/* Navigation Items */}
        {navItems.map((item) => {
          const isActive = currentRoute === item.name;
          return (
            <TouchableOpacity
              key={item.name}
              style={[
                styles.drawerItem,
                isActive && {
                  backgroundColor: colors.primarySoft,
                  borderLeftWidth: 4,
                  borderLeftColor: colors.primary,
                },
              ]}
              // From the menu: the GST invoice opens without a preselected customer, and Customers /
              // Vendors / Stock open their list (not the customer, vendor or item that was open before)
              onPress={() =>
                props.navigation.navigate(
                  item.name,
                  item.name === 'gst-invoice'
                    ? { customer: '' }
                    : item.name === 'stock'
                      ? { list: String(Date.now()), filter: '' }
                      : item.name === 'customers' || item.name === 'vendors'
                        ? { list: String(Date.now()) }
                        : undefined
                )
              }
            >
              <Text style={styles.drawerItemIcon}>{item.icon}</Text>
              <Text
                style={[
                  styles.drawerItemText,
                  { color: colors.text },
                  isActive && { color: colors.primary, fontWeight: '700' },
                ]}
              >
                {item.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Logout Button */}
      <TouchableOpacity
        style={[
          styles.logoutButton,
          {
            backgroundColor: colors.dangerBg,
            borderColor: colors.dangerBorder,
          },
        ]}
        onPress={handleLogout}
      >
        <Text style={styles.logoutIcon}>🚪</Text>
        <Text style={[styles.logoutText, { color: colors.danger }]}>Logout</Text>
      </TouchableOpacity>
    </SafeAreaView>
  );
}

/**
 * Interactive left edge trigger and dynamic indicator line.
 * Automatically pops open the drawer when moving the cursor to the left side of the screen on web,
 * and allows clicking/tapping to open.
 */
function LeftEdgeDrawerTrigger({ primaryColor }: { primaryColor: string }) {
  const [isHovered, setIsHovered] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;

    let triggerTimeout: any = null;

    const handleMouseMove = (e: MouseEvent) => {
      // When cursor moves within 18px of the left edge of the screen
      if (e.clientX <= 18 && e.clientX >= 0) {
        setIsHovered(true);
        if (!triggerTimeout) {
          triggerTimeout = setTimeout(() => {
            openAppDrawer();
            triggerTimeout = null;
          }, 60);
        }
      } else if (e.clientX > 30) {
        setIsHovered(false);
        if (triggerTimeout) {
          clearTimeout(triggerTimeout);
          triggerTimeout = null;
        }
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      if (triggerTimeout) clearTimeout(triggerTimeout);
    };
  }, []);

  return (
    <TouchableOpacity
      activeOpacity={0.8}
      style={[
        styles.dynamicEdgeLineContainer,
        isHovered && styles.dynamicEdgeLineContainerHovered,
      ]}
      onPress={() => {
        openAppDrawer();
      }}
      {...(Platform.OS === 'web'
        ? {
            onMouseEnter: () => {
              setIsHovered(true);
              openAppDrawer();
            },
            onMouseLeave: () => {
              setIsHovered(false);
            },
          }
        : {})}
    >
      <View
        style={[
          styles.dynamicIndicatorBar,
          {
            backgroundColor: primaryColor,
            width: isHovered ? 5 : 3,
            opacity: isHovered ? 1 : 0.65,
          },
        ]}
      />
      <View
        style={[
          styles.dynamicIndicatorPill,
          {
            backgroundColor: primaryColor,
            opacity: isHovered ? 1 : 0,
            transform: [{ scale: isHovered ? 1 : 0.8 }],
          },
        ]}
      >
        <Text style={styles.dynamicIndicatorArrow}>›</Text>
      </View>
    </TouchableOpacity>
  );
}

export default function AppLayout() {
  const { colors } = useTheme();
  const { user } = useContext(AuthContext);

  // Keeps transaction numbers, payment splits and auto-descriptions correct for all customers
  useLedgerSync(user?.uid);
  // Keeps each item's stored stock and average buying cost equal to its stock lines
  useStockSync(user?.uid);
  // Recycle Bin: things deleted more than 30 days ago are removed for good
  useBinCleanup(user?.uid);

  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: colors.background }}>
      <Drawer
        // Back goes to the screen seen before, one by one (not straight to the Dashboard)
        backBehavior="history"
        screenOptions={{
          drawerType: 'slide',
          swipeEdgeWidth: 100,
          swipeEnabled: true,
          drawerStyle: {
            backgroundColor: colors.background,
            width: 280,
          },
          headerStyle: {
            backgroundColor: colors.primary,
          },
          headerTintColor: '#fff',
          headerTitleStyle: {
            fontWeight: 'bold',
          },
          // '📴 Offline' badge (only while there is no internet); tap for what works offline
          headerRight: () => <OfflineChip />,
        }}
        drawerContent={CustomDrawerContent}
      >
        <Drawer.Screen
          name="dashboard"
          options={{
            title: 'Dashboard',
            drawerLabel: 'Dashboard',
          }}
        />
        <Drawer.Screen
          name="customers"
          options={{
            title: 'Customers',
            drawerLabel: 'Customers',
          }}
        />
        <Drawer.Screen
          name="vendors"
          options={{
            title: 'Vendors',
            drawerLabel: 'Vendors',
          }}
        />
        <Drawer.Screen
          name="stock"
          options={{
            title: 'Stock',
            drawerLabel: 'Stock',
          }}
        />
        <Drawer.Screen
          name="gst-invoice"
          options={{
            title: 'GST Invoice',
            drawerLabel: 'GST Invoice',
          }}
        />
        <Drawer.Screen
          name="reports"
          options={{
            title: 'Transaction Reports',
            drawerLabel: 'Reports',
          }}
        />
        <Drawer.Screen
          name="recycle-bin"
          options={{
            title: 'Recycle Bin',
            drawerLabel: 'Recycle Bin',
          }}
        />
        <Drawer.Screen
          name="settings"
          options={{
            title: 'Settings',
            drawerLabel: 'Settings',
          }}
        />
      </Drawer>

      {/* Dynamic line that pops up menu when cursor moves to the left edge of screen */}
      <LeftEdgeDrawerTrigger primaryColor={colors.primary} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  drawerContainer: {
    flex: 1,
  },
  drawerContent: {
    flex: 1,
    paddingTop: 20,
  },
  drawerHeader: {
    paddingHorizontal: 16,
    paddingBottom: 20,
    borderBottomWidth: 1,
    marginBottom: 20,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 8,
  },
  brandLogo: {
    width: 36,
    height: 36,
    borderRadius: 9,
  },
  appName: {
    fontSize: 24,
    fontWeight: 'bold',
  },
  userEmail: {
    fontSize: 13,
  },
  drawerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginHorizontal: 8,
    marginBottom: 8,
    borderRadius: 8,
  },
  drawerItemIcon: {
    fontSize: 20,
    marginRight: 12,
  },
  drawerItemText: {
    fontSize: 16,
    fontWeight: '500',
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 16,
    marginBottom: 20,
    paddingVertical: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  logoutIcon: {
    fontSize: 18,
    marginRight: 8,
  },
  logoutText: {
    fontSize: 14,
    fontWeight: '600',
  },
  dynamicEdgeLineContainer: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 16,
    zIndex: 9999,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  dynamicEdgeLineContainerHovered: {
    width: 26,
  },
  dynamicIndicatorBar: {
    position: 'absolute',
    left: 0,
    top: '25%',
    bottom: '25%',
    borderRadius: 3,
  },
  dynamicIndicatorPill: {
    marginLeft: 3,
    width: 20,
    height: 40,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 1, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 3,
  },
  dynamicIndicatorArrow: {
    color: '#fff',
    fontSize: 16,
    fontWeight: 'bold',
  },
});
