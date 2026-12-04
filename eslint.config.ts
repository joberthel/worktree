import antfu from '@antfu/eslint-config'

export default antfu(
  {
    react: true,
    typescript: {
      tsconfigPath: 'tsconfig.eslint.json',
      parserOptions: {
        project: ['tsconfig.eslint.json'],
        projectService: false,
      },
      overridesTypeAware: {
        'ts/no-deprecated': 'error',
      },
    },
    rules: {
      'max-lines': [
        'warn',
        { max: 450, skipBlankLines: true, skipComments: true },
      ],
      'max-lines-per-function': [
        'warn',
        { max: 75, skipBlankLines: true, skipComments: true },
      ],
      'max-depth': ['warn', 5],
      'complexity': ['warn', 15],
      'max-params': ['warn', 5],
    },
  },
  {
    files: [
      '**/*.test.ts',
      '**/*.test.tsx',
    ],
    rules: {
      'ts/no-unsafe-assignment': 'off',
      'ts/no-unsafe-member-access': 'off',
      'ts/no-unsafe-call': 'off',
      'ts/no-unsafe-argument': 'off',
      'ts/no-unsafe-return': 'off',
      'max-lines-per-function': 'off',
    },
  },
  {
    files: ['**/package.json'],
    rules: {
      'max-lines': 'off',
    },
  },
) as any
