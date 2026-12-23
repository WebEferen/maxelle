require('react-native-gesture-handler/jestSetup');
jest.mock('react-native-worklets', () => require('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));
jest.mock('expo-gl', () => ({ GLView: jest.requireActual('react-native').View }));
jest.mock('react-native-webview', () => ({ WebView: jest.requireActual('react-native').View }));
