export { saveAnswer } from './answers.ts';
export { DUMMY_PROFILE } from './dummy.ts';
export { backupPath, writeProfile } from './save.ts';
export { applicationProfileFingerprint, profileFingerprint } from './fingerprint.ts';
export { defaultProfilePath, formatIssue, loadProfile, parseProfile, ProfileError } from './load.ts';
export type { LoadedProfile, ProfileIssue } from './load.ts';
export { isDryRun } from './mode.ts';
export { answersQuestion, normalizeQuestionKey } from './normalize.ts';
export { AnswerValueSchema, ProfileSchema } from './schema.ts';
export type { Profile } from './schema.ts';
export { answerLayer } from './answers.ts';
export { legacyProfilePath, migrateLegacyProfile, migratedPath, type Migration } from './migrate.ts';
export { BASE_LAYER, DEFAULT_ROLE, isRoleSlug, ROLE_SLUG, slugify } from './role-slug.ts';
export {
  copyRole, createRole, defaultRole, deleteRole, listRoles, renameRole, RoleError, setDefaultRole, type RoleSummary,
} from './role-store.ts';
export {
  BASE_KEYS, deepMerge, loadRole, mergeRole, profilesRoot, readRoleFiles, roleExists, splitForRole, splitProfile, writeRoleFiles,
  type AnswerBank, type Layer, type RoleFiles,
} from './roles.ts';
export { isRoleIndependent } from './scope.ts';
export {
  fileSource, loadFromSource, profileStore, roleSource, sourceArgs, sourceRole, type ProfileSource, type ProfileStore,
} from './source.ts';
export { isTestOwned, TEST_OWNED_DIR } from './owned.ts';
