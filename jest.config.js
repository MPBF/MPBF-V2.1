/** @type {import('jest').Config} */
// Disposable PostgreSQL integration suites require their dedicated scripts
// (npm run test:daily-attendance, npm run test:attendance-workbook, or npm run test:db).
const disposableDbTestIgnorePatterns = [
  ...(process.env.DAILY_ATTENDANCE_TEST_DATABASE_URL
    ? []
    : ["<rootDir>/server/tests/daily-attendance\\.test\\.ts$"]),
  ...(process.env.ATTENDANCE_WORKBOOK_TEST_DATABASE_URL
    ? []
    : ["<rootDir>/server/tests/attendance-workbook\\.test\\.ts$"]),
];

export default {
  preset: "ts-jest/presets/default-esm",
  extensionsToTreatAsEsm: [".ts"],
  testEnvironment: "node",
  testMatch: ["**/tests/**/*.test.ts"],
  modulePathIgnorePatterns: ["<rootDir>/\\.agents/", "<rootDir>/\\.local/", "<rootDir>/dist/"],
  testPathIgnorePatterns: [
    "/node_modules/",
    "<rootDir>/\\.agents/",
    "<rootDir>/\\.local/",
    "<rootDir>/dist/",
    ...disposableDbTestIgnorePatterns,
  ],
  testTimeout: 60000,
  moduleNameMapper: {
    "^@shared/(.*)$": "<rootDir>/shared/$1",
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
  // Transform ESM-only packages that Jest can't handle natively
  transformIgnorePatterns: [
    "/node_modules/(?!(exceljs|archiver-utils|archiver|zip-stream|compress-commons|uuid)/)",
  ],
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        useESM: true,
      },
    ],
    "^.+\\.js$": [
      "ts-jest",
      {
        useESM: true,
      },
    ],
  },
};
