const path = require('node:path')
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config')
module.exports = mergeConfig(getDefaultConfig(__dirname), {
  resolver: {nodeModulesPaths: [path.resolve(__dirname, 'node_modules')]},
  watchFolders: ['../frontend/src', '../web/logos'].map((dir) => path.resolve(__dirname, dir)),
})
