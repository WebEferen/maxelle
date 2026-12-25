import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright';
import { addEvent } from '../../../packages/core/index.js';
import { faults, type App } from '../harness/app.js';
import { fakeApple, fakeGoogleCalendar, googleOrigin } from '../harness/calendars.js';
import { fakeCloud } from '../harness/cloud.js';
import { openPhoneWeb } from '../harness/phone-web.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { addPhone, go, signIn, synced, syncNow } from './steps.js';

const skip = process.platform !== 'darwin' && 'Apple Calendar is on a Mac';
const pictures = process.env.E2E_CALENDAR_PICTURES;
const picture = async (page: Page, name: string) => {
  if (!pictures) return;
  await mkdir(pictures, { recursive: true });
  await page.screenshot({ path: `${pictures}/${name}.png` });
};

const today = new Date().toISOString().slice(0, 10);
const onDay = (offset: number) =>
  new Date(Date.parse(today + 'T12:00:00Z') + offset * 86_400_000).toISOString().slice(0, 10);
const monday = -((new Date().getUTCDay() + 6) % 7);
const at = (date: string, time: string) => new Date(`${date}T${time}:00Z`).toISOString();
const span = (title: string, date: string, start: string, end: string, calendar = 'Work') => ({
  title,
  start: at(date, start),
  end: at(date, end),
  calendar,
});

async function connect(app: App) {
  for (const [id, name, url, token] of [
    ['apple-calendar', 'Apple Calendar', undefined, undefined],
    ['google-calendar', 'Google Calendar', googleOrigin + '/mcp/v1', 'e2e-token'],
  ])
    await app.api('POST', '/v1/integrations', {
      id,
      name,
      provider: id,
      kind: 'mcp',
      ...(url ? { url, token } : {}),
    });
}

walk(
  'connected calendars show in Maxelle, own events reach Apple Calendar, and the phone sees them',
  async (open) => {
    const apple = await fakeApple({
      sync: span('Team sync', today, '09:00', '09:30'),
      same: span('Design review', today, '14:00', '15:00'),
      release: {
        ...span('Release call with the whole team', today, '23:00', '23:30'),
        place: 'Room 4',
        link: 'https://example.zoom.us/j/123456',
      },
      holiday: { ...span('Company holiday', today, '00:00', '23:59', 'Holidays'), allDay: true },
      dentist: span('Dentist', onDay(monday + 2), '11:00', '12:00', 'Home'),
      planning: span('Quarter planning', onDay(monday + 3), '13:00', '15:00'),
      gym: span('Climbing', onDay(monday + 1), '18:00', '19:30', 'Home'),
    });
    const google = await fakeGoogleCalendar([
      span('Team sync', today, '09:00', '09:30'),
      span('Lunch with Ana', today, '12:00', '13:00'),
      span('Supplier visit', onDay(monday + 4), '10:00', '11:00'),
    ]);
    const cloud = await fakeCloud();
    try {
      let workspace = ready();
      workspace = addEvent(workspace, {
        title: 'Design review',
        date: today,
        start: '14:00',
        end: '15:00',
      });
      const app = await open({
        workspace,
        cloud,
        calendar: apple.url,
        routes: { [googleOrigin]: google.url },
      });
      const { page } = app;
      const titles = () => [...apple.events.values()].map(({ title }) => title);
      const shown = (title: string) => page.locator('.plan-agenda, .week').getByText(title);
      const switches = page.getByRole('dialog');
      const toggle = (name: string) => switches.getByText(name, { exact: true }).click();
      const openSwitches = () => page.getByRole('button', { name: 'Calendars' }).click();
      const closeDialog = () => switches.getByRole('button', { name: 'Close' }).click();

      await connect(app);
      await go(page, 'Calendar');
      assert.equal(await shown('Team sync').count(), 0);
      assert.equal(apple.asked.length, 0);
      await openSwitches();
      await toggle('Show Apple Calendar');
      await shown('Team sync').first().waitFor();
      assert.equal(apple.asked[0], true);
      await toggle('Show Google Calendar');
      await shown('Lunch with Ana').waitFor();
      assert.deepEqual(await faults(page), []);
      await picture(page, 'switches-1440');
      await closeDialog();

      // Read by both services, and a copy of an own event: each shows once.
      assert.equal(await shown('Team sync').count(), 1);
      assert.equal(await shown('Design review').count(), 1);
      await shown('Company holiday').waitFor();
      assert.deepEqual(await faults(page), []);

      await shown('Release call with the whole team').click();
      await switches.getByText('Room 4').waitFor();
      await switches.getByRole('button', { name: 'Join' }).waitFor();
      assert.deepEqual(await faults(page), []);
      await picture(page, 'details-1440');
      await closeDialog();

      await openSwitches();
      await toggle('Also add my events to Apple Calendar');
      await closeDialog();

      const addEventByHand = async (title: string) => {
        await page.getByRole('button', { name: 'Add to calendar' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Event' }).click();
        await page.getByRole('dialog').getByLabel('Title').fill(title);
        await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
      };
      await addEventByHand('Call the bank');
      await waitFor(() => titles().includes('Call the bank'), 'The event was not written.');
      await shown('Call the bank').click();
      await page.getByRole('dialog').getByLabel('Title').fill('Call the bank again');
      await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
      await waitFor(
        () => titles().includes('Call the bank again') && !titles().includes('Call the bank'),
        'The change did not reach the calendar.',
      );
      assert.equal(await shown('Call the bank again').count(), 1);

      await page.getByRole('button', { name: 'Week' }).click();
      await shown('Quarter planning').waitFor();
      assert.deepEqual(await faults(page), []);
      await picture(page, 'week-1440');
      await page.setViewportSize({ width: 1180, height: 800 });
      await picture(page, 'week-1180');
      await openSwitches();
      await picture(page, 'switches-1180');
      await closeDialog();
      await page.setViewportSize({ width: 680, height: 800 });
      assert.deepEqual(await faults(page), []);
      await picture(page, 'week-680');
      await openSwitches();
      await picture(page, 'switches-680');
      await closeDialog();
      await shown('Quarter planning').click();
      await picture(page, 'details-680');
      await closeDialog();
      await page.getByRole('button', { name: 'Day', exact: true }).click();
      await picture(page, 'day-680');
      await page.setViewportSize({ width: 1440, height: 900 });
      await picture(page, 'day-1440');

      // Only what Maxelle made goes.
      await shown('Call the bank again').click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await waitFor(
        () => !titles().includes('Call the bank again'),
        'The event stayed in the calendar.',
      );
      await shown('Design review').click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
      await shown('Design review').waitFor();
      assert.equal(apple.events.size, 7);
      assert.ok(apple.events.has('same'));

      // An event goes to Google only with the click on its card.
      await addEventByHand('Offsite notes');
      await shown('Offsite notes').click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Add to Google Calendar' })
        .click();
      const card = page.getByRole('region', { name: 'Prepared event' });
      await card.waitFor();
      assert.equal(google.created.length, 0);
      await card.getByRole('button', { name: 'Add to calendar' }).click();
      await card.getByText('Added').waitFor();
      assert.equal(google.created[0]!.summary, 'Offsite notes');

      await signIn(app, 'ann');
      await synced(page);
      const { code } = await addPhone(page);
      await syncNow(page);
      const mobile = await openPhoneWeb(cloud, 'ann', code);
      try {
        const phone = mobile.page;
        await phone.getByRole('button', { name: 'Close' }).click();
        await phone
          .getByRole('button', { name: /^Next up:/ })
          .filter({ visible: true })
          .waitFor();
        await picture(phone, 'phone-home');
        await phone.goto(new URL('/plan', phone.url()).href);
        const lunch = phone.getByRole('button', { name: /Lunch with Ana/ });
        await lunch.waitFor();
        assert.equal(await phone.getByRole('button', { name: /Team sync/ }).count(), 1);
        const off = ['region', 'label-content-name-mismatch'];
        assert.deepEqual(await faults(phone, off), []);
        await picture(phone, 'phone-plan');
        await phone.getByRole('button', { name: /Release call/ }).click();
        await phone.getByRole('button', { name: 'Join' }).waitFor();
        // The sheet fades in; the picture waits for it.
        await phone.waitForTimeout(800);
        await picture(phone, 'phone-details');
      } finally {
        await mobile.close();
      }

      // Switched off, the events leave at once, and the copy of the sync loses them too.
      await go(page, 'Calendar');
      await openSwitches();
      await toggle('Show Google Calendar');
      await closeDialog();
      assert.equal(await shown('Lunch with Ana').count(), 0);
      await shown('Team sync').waitFor();
      await openSwitches();
      await toggle('Show Apple Calendar');
      await closeDialog();
      assert.equal(await shown('Team sync').count(), 0);
      await waitFor(() => !app.workspace().outside?.length, 'The events were not dropped.');
      await syncNow(page);
      const later = await openPhoneWeb(cloud, 'ann', code);
      try {
        await later.page.getByRole('button', { name: 'Close' }).click();
        await later.page.goto(new URL('/plan', later.page.url()).href);
        await later.page.getByText('Offsite notes').first().waitFor();
        assert.equal(await later.page.getByText('Lunch with Ana').count(), 0);
      } finally {
        await later.close();
      }
    } finally {
      await cloud.close();
      await apple.close();
      await google.close();
    }
  },
  skip,
);
