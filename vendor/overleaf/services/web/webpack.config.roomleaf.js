// Builds only the Overleaf editor page (no marketing/admin pages).
const config = require('./webpack.config.prod.js')
config.entry = {
  'pages/ide': './frontend/js/pages/ide.tsx',
  'main-style': './frontend/stylesheets/main-style.scss',
}
config.devtool = 'hidden-source-map' // resolve-url-loader needs it; .map files are deleted afterwards
config.output = { ...config.output, path: require('path').resolve(__dirname, '../../../../build/web') }
config.performance = { hints: false }
module.exports = config
