const path = require('path');

/** @type {import('webpack').Configuration} */
module.exports = {
  entry: './app.js',
  target: 'web',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'bundle.js',
    clean: true
  },
  resolve: {
    extensions: ['.js'],
    symlinks: false
  },
  devtool: 'source-map',
  devServer: {
    static: {
      directory: __dirname
    },
    port: 5173,
    hot: false,
    liveReload: true
  }
};
