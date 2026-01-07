const path = require("path");

/** @type {import('webpack').Configuration} */
module.exports = {
  entry: "./app.ts",
  target: "web",
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "bundle.js",
    clean: true,
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        use: "ts-loader",
        exclude: /node_modules/,
      },
    ],
  },
  resolve: {
    extensions: [".ts", ".js"],
    symlinks: false,
  },
  devtool: "source-map",
  devServer: {
    static: {
      directory: __dirname,
    },
    port: 5173,
    hot: false,
    liveReload: true,
  },
};
