import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import './testHooks.mjs';

const html = {};

before(async () => {
  const files = {
    nav: './NavBar.tsx',
    footer: './Footer.tsx',
    home: '../page.tsx',
    about: '../about/page.tsx',
    team: '../team/page.tsx',
    sponsors: '../sponsors/page.tsx',
    contact: '../contact/page.tsx',
  };
  for (const [name, file] of Object.entries(files)) {
    html[name] = renderToStaticMarkup(createElement((await import(file)).default));
  }
});

const attribute = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

test('every link has an accessible name', () => {
  for (const [name, markup] of Object.entries(html)) {
    for (const [link, open, content] of markup.matchAll(/(<a\s[^>]*>)(.*?)<\/a>/gs)) {
      const alt = [...content.matchAll(/<img\s[^>]*>/g)].map(([image]) => attribute(image, 'alt') ?? '').join('');
      const text = content.replace(/<[^>]*>/g, '');
      assert.ok((attribute(open, 'aria-label') ?? text + alt).trim(), `${name}: ${link.slice(0, 160)}`);
    }
  }
});

test('every page has exactly one h1', () => {
  for (const name of ['home', 'about', 'team', 'sponsors', 'contact']) {
    assert.equal(html[name].match(/<h1[\s>]/g)?.length ?? 0, 1, name);
  }
});

test('the closed mobile menu is hidden from the keyboard and reported as closed', () => {
  const toggle = html.nav.match(/<button\s[^>]*>/)[0];
  assert.equal(attribute(toggle, 'aria-expanded'), 'false');
  const menu = [...html.nav.matchAll(/<div\s[^>]*>/g)]
    .map(([tag]) => tag)
    .find(tag => attribute(tag, 'id') === attribute(toggle, 'aria-controls'));
  assert.ok(menu, 'aria-controls names the menu');
  assert.match(attribute(menu, 'class'), /(^| )invisible( |$)/);
});

test('team stat cards link to sections that exist', () => {
  const targets = [...html.team.matchAll(/<a\s[^>]*href="#([^"]+)"/g)].map(match => match[1]);
  assert.ok(targets.length > 0, 'stat cards are links');
  for (const target of targets) assert.ok(html.team.includes(` id="${target}"`), target);
});

test('team portraits are lazy and served through the image optimiser', () => {
  const portraits = [...html.team.matchAll(/<img\s[^>]*>/g)]
    .map(([tag]) => tag)
    .filter(tag => attribute(tag, 'alt'));
  assert.ok(portraits.length > 40);
  for (const portrait of portraits) {
    assert.equal(attribute(portrait, 'loading'), 'lazy', portrait);
    assert.match(attribute(portrait, 'src'), /^\/_next\/image\?/);
  }
});
