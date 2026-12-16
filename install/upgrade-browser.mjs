import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [previous, target, passwordFile] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(30000);
const task = page.locator('#task-list').getByText('Upgrade canary', { exact: true });
const openUpdates = async () => {
  await page.locator('#settings-open').click();
  await page.locator('[aria-controls="settings-updates"]').click();
};
try {
  await page.goto('http://localhost:32993');
  await page.locator('#password').fill(readFileSync(passwordFile, 'utf8').trim());
  await page.locator('#login-form button').click();
  await page.locator('#add-open').click();
  await page.locator('#task-input').fill('Upgrade canary');
  await page.locator('#add-submit').click();
  await task.waitFor();
  await openUpdates();
  await page.waitForFunction(version => document.querySelector('#update-current').textContent === version, previous.slice(1));
  await page.locator('#update-check').click();
  await page.waitForFunction(version => document.querySelector('#update-latest').textContent === version, target.slice(1));
  console.log('Previous installation found candidate. Confirming update in Chrome.');
  let confirmed = false;
  page.once('dialog', async dialog => {
    confirmed = dialog.type() === 'confirm' && dialog.message().includes(target.slice(1));
    if (confirmed) await dialog.accept();
    else await dialog.dismiss();
  });
  const queued = page.waitForResponse(r => r.url().endsWith('/api/updates/install') && r.request().method() === 'POST');
  await page.locator('#update-install').click();
  assert.equal((await queued).status(), 202);
  assert.ok(confirmed);
  await page.waitForFunction(() => {
    const status = document.querySelector('#update-state').textContent;
    return !document.querySelector('#update-reload').hidden || /не выполнено|не запустилось|Не удалось/.test(status);
  }, null, {timeout: 420000});
  assert.equal(await page.locator('#update-state').textContent(), 'Обновление установлено.');
  assert.equal(await page.locator('#update-current').textContent(), target.slice(1));
  await page.locator('#update-reload').click();
  await task.waitFor();
  await openUpdates();
  await page.waitForFunction(version => document.querySelector('#update-current').textContent === version, target.slice(1));
  assert.equal(await page.locator('#update-install').isDisabled(), true);
  console.log('Update succeeded. Session and task survived reload.');
} catch (error) {
  console.error(await page.locator('#settings-updates').innerText({timeout:2000}).catch(()=>'No status available'));
  throw error;
} finally {
  await browser.close();
}
