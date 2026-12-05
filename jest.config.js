/**
 * jest.config.js — OCMS unit test configuration
 * Uses ts-jest with strict TypeScript checking for both .ts and .tsx tests.
 */

/** @type {import('jest').Config} */
module.exports = {
    testEnvironment: "node",
    transform: {
        "^.+\\.tsx?$": [
            "ts-jest",
            {
                tsconfig: {
                    module: "commonjs",
                    moduleResolution: "node",
                    jsx: "react-jsx",
                    esModuleInterop: true,
                    allowSyntheticDefaultImports: true,
                    strict: true,
                },
            },
        ],
    },
    moduleNameMapper: {
        "^@/(.*)$": "<rootDir>/src/$1",
    },
    testMatch: ["**/__tests__/**/*.test.{ts,tsx}"],
    collectCoverageFrom: [
        "src/lib/**/*.ts",
        "src/app/api/**/*.ts",
        "src/auth.ts",
        "!src/**/*.d.ts",
    ],
    coverageReporters: ["text", "lcov"],
};
