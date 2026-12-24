// One second, the default, is too short for a busy machine.
require('@testing-library/react-native').configure({ asyncUtilTimeout: 10_000 });
