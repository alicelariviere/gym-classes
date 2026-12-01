import type { CapacitorConfig } from '@capacitor/cli';

// The app's screens are built into the app (dist/), so it never depends on
// the website or its offline cache. Only the Glasgow Club scripts are fetched
// from the website at run time (see src/lib/native.ts), so they can be fixed
// without a reinstall.
const config: CapacitorConfig = {
  appId: 'io.github.alicelariviere.gym',
  appName: 'Gym',
  webDir: 'dist',
  android: {
    backgroundColor: '#004D57',
  },
};

export default config;
