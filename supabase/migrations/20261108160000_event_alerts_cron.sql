-- Check for due event alerts every other day at 16:05 UTC (daytime across the Americas and Europe). send-event-alerts
-- only sends inside each person's local daytime, at most one push every 2 days and one email every 6 days.
select cron.unschedule('send-event-alerts-hourly') where exists (select 1 from cron.job where jobname = 'send-event-alerts-hourly');
select cron.unschedule('send-event-alerts') where exists (select 1 from cron.job where jobname = 'send-event-alerts');
select cron.schedule(
  'send-event-alerts',
  '5 16 */2 * *',
  $$
  select net.http_post(
    url := 'https://mpgrjzubegorcijgfjri.supabase.co/functions/v1/send-event-alerts',
    body := '{"mode": "run"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY')
    ),
    timeout_milliseconds := 120000
  );
  $$
);
