import type { ConnectorDefinition } from '../contracts.js';
import appleCalendar from './apple-calendar.js';
import appleMail from './apple-mail.js';
import appleNotes from './apple-notes.js';
import appleReminders from './apple-reminders.js';
import appleContacts from './apple-contacts.js';
import gmail from './gmail.js';
import googleCalendar from './google-calendar.js';
import googleDrive from './google-drive.js';
import notion from './notion.js';
import todoist from './todoist.js';
import ticktick from './ticktick.js';
import evernote from './evernote.js';
import dropbox from './dropbox.js';
import calendly from './calendly.js';
import calCom from './cal-com.js';
import readwise from './readwise.js';
import ifttt from './ifttt.js';
import airtable from './airtable.js';
import clickup from './clickup.js';
import monday from './monday.js';
import miro from './miro.js';
import granola from './granola.js';
import fireflies from './fireflies.js';
import intercom from './intercom.js';
import attio from './attio.js';
import instantly from './instantly.js';
import zapier from './zapier.js';
import typeform from './typeform.js';
import tally from './tally.js';
import paypal from './paypal.js';
import square from './square.js';
import higgsfield from './higgsfield.js';
import suno from './suno.js';
import canva from './canva.js';
import gamma from './gamma.js';
import webflow from './webflow.js';
import wix from './wix.js';
import gitlab from './gitlab.js';
import sentry from './sentry.js';
import vercel from './vercel.js';
import netlify from './netlify.js';
import supabase from './supabase.js';
import posthog from './posthog.js';
import amplitude from './amplitude.js';
import huggingFace from './hugging-face.js';
import context7 from './context7.js';
import deepwiki from './deepwiki.js';
import exa from './exa.js';
import github from './github.js';
import microsoftLearn from './microsoft-learn.js';
import jira from './jira.js';
import linear from './linear.js';
import githubWebhook from './github-webhook.js';
import x from './x.js';
import producthunt from './producthunt.js';

/** Every integration in the catalogue, in the order people see it. A new one adds its file and a line here. */
export const connectors: readonly ConnectorDefinition[] = [
  appleCalendar,
  appleMail,
  appleNotes,
  appleReminders,
  appleContacts,
  gmail,
  googleCalendar,
  googleDrive,
  notion,
  todoist,
  ticktick,
  evernote,
  dropbox,
  calendly,
  calCom,
  readwise,
  ifttt,
  airtable,
  clickup,
  monday,
  miro,
  granola,
  fireflies,
  intercom,
  attio,
  instantly,
  x,
  producthunt,
  zapier,
  typeform,
  tally,
  paypal,
  square,
  higgsfield,
  suno,
  canva,
  gamma,
  webflow,
  wix,
  gitlab,
  sentry,
  vercel,
  netlify,
  supabase,
  posthog,
  amplitude,
  huggingFace,
  context7,
  deepwiki,
  exa,
  github,
  microsoftLearn,
  jira,
  linear,
  githubWebhook,
];
