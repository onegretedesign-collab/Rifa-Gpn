import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', '.netlify/**/*', 'src/**/*', 'server.ts', 'netlify/**/*', 'vite.config.ts']
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
