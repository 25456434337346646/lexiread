import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.lexiread.app',
  appName: '词阅',
  webDir: 'dist',
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#F4F2EC',
  },
};

export default config;
