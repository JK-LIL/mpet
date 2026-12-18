#!/usr/bin/env node
// Invoked by export-native-mera.py. Read the live paw-blush module in Chromium.
'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {launchChromium} = require('./check-headless-gl.cjs');

async function main() {
  const source = readFileSync(join(__dirname, '../lab/js/paw-expression.js'), 'utf8');
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(async source => {
      const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
      try {
        const {pawBlushTexture} = await import(url);
        const {image, hot, warm} = pawBlushTexture();
        const frame = ({bounds, rect}) => ({bounds, rect});
        return {
          width: image.width, height: image.height,
          png: image.toDataURL('image/png').split(',')[1],
          hot: frame(hot), warm: frame(warm),
        };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, source);
    process.stdout.write(JSON.stringify(result));
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
