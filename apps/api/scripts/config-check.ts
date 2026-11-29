/**
 * Checks a production or staging environment BEFORE it is deployed, with the same rules the API applies
 * when it starts (productionConfigErrors), and lists which optional integrations are configured.
 *
 *   npm run config:check -w @geoattend/api
 *   docker compose run --rm --no-deps api node --import tsx apps/api/scripts/config-check.ts   (what deploy runs)
 *
 * It prints setting NAMES only, never values. Exit 1 when the API would refuse to start.
 * "Configured" means a value is present, not that it works: npm run integrations:check proves that.
 */
import { config, productionConfigErrors } from '../src/config.js';

const errors = [...productionConfigErrors(process.env)];
if (!config.isProduction) errors.unshift('NODE_ENV must be production on a staging or production server.');

const has = (...names: string[]) => names.every((n) => (process.env[n] ?? '').trim() !== '');
const env = (n: string) => (process.env[n] ?? '').trim().toLowerCase();

/** E-mail: the provider the API would pick (config.email.provider) and whether its own settings are present. */
const mail = config.email.provider;
const mailReady: Record<string, boolean> = {
  smtp: has('SMTP_URL'),
  ses: has('AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'),
  postmark: has('POSTMARK_SERVER_TOKEN'),
  outbox: false, // development and tests only: nothing leaves the server
  none: false,
};
const mailWebhook = mail === 'ses' ? has('EMAIL_WEBHOOK_SNS_TOPIC_ARN') : mail === 'postmark' ? has('EMAIL_WEBHOOK_USER', 'EMAIL_WEBHOOK_PASSWORD') : false;

/** Payments: PAYMENT_GATEWAY (razorpay | mock | unset); unset means no online payments, bank transfers only. */
const gateway = env('PAYMENT_GATEWAY');
const gatewayReady = gateway === 'razorpay' && has('RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET');

/** SMS sign-in codes (lib/sms): msg91 or twilio; `log` never sends. The API itself checks each provider's settings. */
const sms = env('SMS_PROVIDER');

const integrations: [string, boolean][] = [
  [`E-mail (EMAIL_PROVIDER=${mail}${mail === 'smtp' ? ', SMTP_URL' : mail === 'ses' ? ', AWS keys' : mail === 'postmark' ? ', POSTMARK_SERVER_TOKEN' : ''})`, mailReady[mail] ?? false],
  [`E-mail bounce webhook (${mail === 'ses' ? 'EMAIL_WEBHOOK_SNS_TOPIC_ARN' : mail === 'postmark' ? 'EMAIL_WEBHOOK_USER, EMAIL_WEBHOOK_PASSWORD' : 'ses or postmark only'})`, mailWebhook],
  [`Online payments (PAYMENT_GATEWAY=${gateway || 'unset'}${gateway === 'razorpay' ? ', RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET' : ''})`, gatewayReady],
  [`SMS codes (SMS_PROVIDER=${sms || 'unset'}${sms === 'msg91' ? ', MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID' : sms === 'twilio' ? ', TWILIO_*' : ''})`, sms === 'msg91' ? has('MSG91_AUTH_KEY', 'MSG91_OTP_TEMPLATE_ID') : sms !== '' && sms !== 'log' && sms !== 'none'],
  ['Alert delivery (ALERT_WEBHOOK_URL or OPS_ALERT_EMAILS)', has('ALERT_WEBHOOK_URL') || has('OPS_ALERT_EMAILS')],
  ['Monitoring token (OPS_TOKEN)', has('OPS_TOKEN')],
  ['Expo push (EXPO_PUSH_ENABLED, EXPO_ACCESS_TOKEN)', config.push.expoPushEnabled && has('EXPO_ACCESS_TOKEN')],
  ['WhatsApp (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID)', has('WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID')],
  ['Admin browser push (VAPID keys)', has('VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY')],
];

console.log(errors.length ? `FAIL  ${errors.length} setting(s) would stop the API from starting:` : 'OK    the API will accept this environment');
for (const e of errors) console.log(`      - ${e}`);
console.log('Integrations (configured is not the same as working; run integrations:check):');
for (const [name, on] of integrations) console.log(`      ${on ? 'configured    ' : 'NOT configured'}  ${name}`);
console.log('      payroll ' + (config.payrollEnabled ? 'ON' : 'off') + ', automatic photo deletion ' + (config.photoAutoDeleteEnabled ? 'ON' : 'off'));
process.exit(errors.length ? 1 : 0);
