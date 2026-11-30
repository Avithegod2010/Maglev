import Constants from 'expo-constants';

/**
 * Which app this is: the normal Maglev, or Maglev Beta (com.maglev.beta), which installs next to it.
 * plugins/withBetaBuild.js sets these in the app config of beta builds only; expo-constants embeds that config in
 * the build, so a normal build reads nothing here and keeps its defaults.
 */
type VariantExtra = { appVariant?: string; defaultFolder?: string };

const extra = (Constants.expoConfig?.extra ?? {}) as VariantExtra;

export const IS_BETA = extra.appVariant === 'beta';

/** The default folder inside Download. The beta app has its own, so the two never write the same files. */
export const DEFAULT_FOLDER_LABEL = `Download/${extra.defaultFolder || 'Maglev'}`;
