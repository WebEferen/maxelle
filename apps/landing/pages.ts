import { emailSignIn } from '../../packages/sync/cloud.ts';

export interface Page {
  path: string;
  name: string;
  title: string;
  description: string;
  heading: string;
  lead: string;
  sections: readonly (readonly [heading: string, ...paragraphs: string[]])[];
}

/** Who runs Maxelle. The privacy policy and the terms are published only once both are filled in. */
export const operator = {
  name: 'MoxxyLabs sp. z o.o.',
  email: 'contact@moxxylabs.com',
  address: 'Kielecka 38B, 41-219 Sosnowiec, Poland',
  numbers: 'KRS 0001270835, NIP 6443603574, REGON 545865206',
};

const updated = 'Last updated December 25, 2026.';

export function pages({ name, email, address, numbers }: typeof operator): Page[] {
  const contact: Page = {
    path: 'contact',
    name: 'Contact',
    title: 'Contact: Maxelle',
    description: 'How to reach the people behind Maxelle.',
    heading: 'Say hello.',
    lead: 'Questions, ideas and bug reports all end up with the people who build Maxelle.',
    sections: [
      ...(email
        ? [
            [
              'Email',
              `[${email}](mailto:${email})`,
              'The best place for anything private.',
            ] as const,
          ]
        : []),
      ['On X', '[@maxelle_ai](https://x.com/maxelle_ai)', 'News, and short questions.'],
      ...(name ? [['The company', name, address, numbers] as const] : []),
      [
        'Something broke?',
        'Tell us your system, the version from Settings and what you did just before. Please leave out keys, passwords and private conversations.',
      ],
    ],
  };
  if (!name || !email) return [contact];
  return [
    contact,
    {
      path: 'privacy',
      name: 'Privacy policy',
      title: 'Privacy policy: Maxelle',
      description: 'What Maxelle keeps on your computer, what leaves it and who receives it.',
      heading: 'Privacy policy',
      lead: updated,
      sections: [
        [
          'The short version',
          'Your workspace is stored on your computer. You need no account, the app has no analytics, and we cannot read your conversations. Data leaves your computer when you use a cloud model, connect a service, look up an address or open a route on your phone, let an agent use the web, turn on syncing, or when the app looks for a new version.',
        ],
        [
          'Who is responsible',
          `${name}, ${address} (${numbers}), is responsible for this website and for the data described here as reaching us. Write to [${email}](mailto:${email}).`,
        ],
        [
          'This website',
          'It sets no cookies and has no forms. Vercel hosts it and handles technical data such as your IP address and browser type to deliver the page and keep it secure. Vercel Web Analytics and Speed Insights also count visits and measure how fast pages load. They record the page, the site you came from, your country, browser and type of device, without cookies and without following you to other sites. Downloads come from GitHub, which receives the same kind of data. Our legal basis is our interest in running a working, secure website and knowing how it is used.',
        ],
        [
          'What the app keeps on your computer',
          'Conversations, profiles, tasks, calendar entries, memory notes and learned routines. API keys go to the credential store of your system. Keys for connected services are encrypted. On a phone, Maxelle keeps its copy of your workspace in an encrypted database. We have no access to any of it.',
        ],
        [
          'Cloud models',
          'When a cloud model answers, the app sends the agent’s instructions, your profile and recent messages from that conversation directly to the provider you picked. Memory notes are included only if you allow it. If you turn on “Promises and replies you owe”, that same model also reads your new messages in the conversation to note what is still open. The app turns most European languages into text on your computer. For other languages a recording can be sent for transcription, only after you choose to. The provider’s own terms and privacy policy apply. With the plan quota, part of Premium and Ultimate, the same content goes through our server and the AI Gateway of Vercel to OpenAI or Anthropic. We choose only services that do not keep it or train on it. We count tokens and do not keep or log what was written. With a local model, replies are written on your computer.',
        ],
        [
          'Browser and computer tasks',
          'To carry out a task you started or set up, an agent reads the page or window it works in, and sometimes takes a picture of it. If a cloud model runs the task, that content goes to its provider.',
        ],
        [
          'Connected services',
          'The app talks directly to the services you connect. Agents only read there. A mail or a draft is made only when you see it whole and click to approve it. An event goes to your Apple or Google calendar only when you choose that, for one event or with a switch for new ones. While an outside calendar is shown, Maxelle keeps the title, time, calendar name, place and meeting link of its events from a week back to 60 days ahead, and they sync to your other devices like your own events when syncing is on. Turning the switch off removes them. What an agent reads there may be passed to the model you picked so it can answer. We do not receive this data, sell it or use it for advertising. This includes data from Google services.',
        ],
        [
          'Places on your tasks and events',
          'You can put a place on a task or an event. You give the place a name. The name, what it belongs to and whether to remind you there are part of your workspace, and sync in the same encrypted copy when syncing is on. A mark that one of your phones knows where the place is travels with them.',
          'The exact point on the map stays on the phone where you set it. We never receive it. We add no address to a place, but a name you type yourself syncs as you wrote it, also when it is an address. The app does not give the names of your places to a model. A model sees one only when you write it in a message.',
          'When you search for an address, it goes to the map service of your phone’s system. On an iPhone that is Apple. When you tap “Take me there”, the destination goes to the map app you chose. Their own privacy policies apply.',
          'When you ask for places near you, your phone sends what to look for and your position to Apple’s map search on an iPhone, or opens the map app elsewhere. We never receive the position, and no model sees it. If you then ask an agent about the results, their names and addresses go to the model.',
          'On an iPhone, you can be reminded when you arrive or leave. The system watches for the place. Maxelle keeps no record of where you go. Using your location is optional, and you can turn it off in the settings of your phone. We do this to provide the feature you asked for. A place stays until you delete it.',
        ],
        [
          'The lock screen of your phone',
          'To keep a Live Activity on your iPhone current while the app is closed, our server receives the phase of the work, how many parts are done out of how many, when it started, which agent picture to show, a random-looking identifier and the push address Apple gave your phone, and passes them to Apple. It receives no names, titles or text. We keep the address of an activity for up to 12 hours and the address that starts one for up to 30 days.',
          'While syncing is on, our server also keeps a push address of your phone, also when you turned notifications off. When your computer has something new, it uses the address to wake the app for a moment, so that the widgets and the lock screen are right. That signal passes through Expo and Apple or Google. It shows nothing and carries none of your data.',
        ],
        [
          'An account and syncing',
          emailSignIn
            ? 'Both are optional. You sign in with Google, GitHub or a code we email you. When you do, we process your email address, the name you give and technical data about the sign-in. Supabase runs the sign-in for us, and Send.io delivers the email with the code.'
            : 'Both are optional. You sign in with Google or GitHub. When you do, we process your email address, the name you give and technical data about the sign-in. Supabase runs the sign-in for us.',
          'Your conversations, tasks, calendar, agents, automations and profile are then encrypted on your device and copied to our database in Frankfurt, run by Supabase and reached through Vercel. The key is your sync code. It never reaches us, so we cannot read the copy or restore it. We do see how many records there are, how large they are and when they change. While Maxelle is open and syncing, Supabase can see that a device of yours is connected, not what it does. API keys for models are part of the encrypted copy unless you turn that off in Settings. A copy of what Maxelle learned about you (memory notes, routines and habits) is part of it too, so your phone can show it to you. So are the names of your integrations and their tools, so your phone can offer them. The connections and their keys stay on your computer.',
          'When you add a webhook while signed in, other services send its events to an address at maxelle.ai. We encrypt each event for your computer as it arrives, keep it until your computer takes it or for 3 days, and cannot read it afterwards.',
          'We do this to provide the service you asked for. The copy stays until you choose Delete the synced copy in Settings. Delete account there removes your sign-in too; records of purchases stay as described below. Supabase and Vercel work for us as processors and may handle data in the United States under the safeguards the law requires.',
        ],
        [
          'Using your computer from your phone',
          'You can let a phone of yours see the browser or the whole screen of your computer, and control it. Each of these is off until you turn it on at the computer, for each phone. The computer shows that it is being watched or controlled and can stop it. The pictures, taps and what you type are encrypted with a key only your two devices have, and pass through Supabase. We cannot see them, and they are not kept.',
        ],
        [
          'The cloud computer',
          'It is part of Premium and Ultimate and starts only when you turn it on or let an agent use it. It is a browser on a machine in Frankfurt, run by Vercel for us. The websites you sign in to there, their cookies and the open pages are stored on that machine so it can carry on next time. What an agent reads there goes to the model you picked. What you type while you are in control is not passed to the agent or kept in our records. We keep when the computer ran, to count the hours of your plan.',
          'Remove it in Settings, Permissions, and the machine is deleted with everything on it. A computer nobody used for 30 days is deleted too. The records of the hours stay for about two months.',
        ],
        [
          'Work in the cloud when your computer is off',
          'This is off unless you turn it on, and it is part of Premium and Ultimate. Maxelle then answers your phone and runs the automations you moved there on a machine in Frankfurt, run by Vercel for us. It is the one exception to what we say about the sync code above: while the switch is on, we keep your sync code, encrypted, and your synced data can be read on that machine while it works. That includes the names of your places and the tasks and events they belong to, but not where they are. It is held in the memory of the machine and is gone when the work ends. We also keep the time of the next automation there.',
          'Turn it off in Settings, Account and sync, and we delete the code and the machine. ChatGPT and Claude sign-ins are never copied there.',
          'An integration works there only if you turn on “Works in the cloud too” for it. We then keep its address and its sign-in or key, encrypted with your sync code, so that your computer and the cloud can use the same one. Like your synced data, it can be read on that machine while Maxelle works there, and Maxelle only reads from the integration. Turn the switch off, or turn off the work in the cloud, and your computer takes the sign-in back and our copy is deleted. If you turn the work off on your phone, the encrypted copy stays, without the code that opens it, until your computer is on again. Google services, programs and apps on your computer cannot be used there.',
        ],
        [
          'Paid plans',
          'When you buy a plan or model credits, you pay on pages run by Stripe. Stripe receives your name, email address, billing address, tax details and card or other payment data, processes the payment, issues receipts and prevents fraud. Stripe also uses some of this data under its own [privacy policy](https://stripe.com/privacy). Your card data never reaches us.',
          'We keep the identifier Stripe gives you next to your account, which plan you have, and a record of credits bought, added and taken back. We do this to provide what you bought and to meet accounting and tax duties. These records stay when you delete the synced copy, for as long as the law requires.',
        ],
        [
          'New versions',
          'The app asks maxelle.ai from time to time whether a new version exists, and downloads it from GitHub. These requests contain technical data such as your IP address and nothing from your workspace.',
        ],
        [
          'When you write to us',
          'We use your message and address to reply, and keep them for as long as the matter needs.',
        ],
        [
          'Your rights',
          `You can ask us for access to the personal data we hold about you, and for its correction, deletion, restriction or transfer. You can object to its use, and complain to the data protection authority where you live. Data in the app is in your hands: you can delete it there at any time.`,
        ],
        ['Changes', 'When this policy changes, the new version appears here with a new date.'],
      ],
    },
    {
      path: 'terms',
      name: 'Terms',
      title: 'Terms of use: Maxelle',
      description: 'The terms for using the Maxelle app and website.',
      heading: 'Terms of use',
      lead: updated,
      sections: [
        [
          'Who you agree with',
          `Maxelle is provided by ${name}, ${address} (${numbers}). By using the app or this website you accept these terms.`,
        ],
        [
          'Using the app',
          'You may install Maxelle and use it for private and business purposes. Do not use it to break the law, to harm others or to get into systems you have no right to use.',
        ],
        [
          'AI makes mistakes',
          'Replies can be wrong or incomplete. Check anything important before you rely on it. Maxelle does not replace medical, legal or financial advice.',
        ],
        [
          'Tasks done for you',
          'You decide what an agent may do and can stop it. Look at what it is about to buy, send or delete before you agree.',
        ],
        [
          'Other services',
          'Models and connected services belong to their providers. Their terms and prices apply to your use of them.',
        ],
        [
          'The voice',
          'Maxelle speaks with Supertonic 3 and understands speech with Parakeet Redux, both on your computer. Do not use the voice in ways that the [license of Supertonic 3](https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE) rules out, such as impersonating someone without their consent. The licenses come with the app.',
        ],
        [
          'Paid plans and credits',
          'Basic is free. Premium and Ultimate are subscriptions billed every month until you cancel. The price shown when you buy includes tax. Stripe handles the payment. You can change or cancel a plan and download invoices under Manage in the app. A cancelled plan stays until the end of the period you paid for, and so does the old plan when you move to a cheaper one. Model credits are used only for models inside Maxelle, cannot be paid out, and are taken back when the payment for them is refunded. Rights you have as a consumer, including any right to withdraw from a purchase, stay as they are.',
        ],
        [
          'No promises we cannot keep',
          'Maxelle is young software and is provided as it is. Keep copies of anything you cannot lose. To the extent the law allows, we are not liable for losses that come from using it. Rights you have as a consumer stay as they are.',
        ],
        ['Contact', `Questions about these terms: [${email}](mailto:${email}).`],
      ],
    },
  ];
}
