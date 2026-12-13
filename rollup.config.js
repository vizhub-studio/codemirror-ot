import commonjs from '@rollup/plugin-commonjs';
import nodeResolve from '@rollup/plugin-node-resolve';

const external = [
  '@codemirror/state',
  '@codemirror/view',
  '@codemirror/commands',
  'assert',
  'ot-json0',
  'ot-json1',
  'jsdom',
  'sharedb',
];
const output = {
  format: 'cjs',
  sourcemap: true,
};
const plugins = [nodeResolve(), commonjs()];

export default [
  {
    external,
    input: './src/index.js',
    output: { ...output, file: './dist/codemirror-ot.js' },
    plugins,
  },
  {
    external,
    input: './test/test.js',
    output: { ...output, file: './dist/test/test.js' },
    plugins,
  },
];
