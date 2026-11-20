-- Refresh the cultural venues of every active city once a night (04:10 UTC), so a search never has to wait on a crawl.
select cron.unschedule('crawl-venues-nightly') where exists (select 1 from cron.job where jobname = 'crawl-venues-nightly');
select cron.schedule(
  'crawl-venues-nightly',
  '10 4 * * *',
  $$
  select net.http_post(
    url := 'https://mpgrjzubegorcijgfjri.supabase.co/functions/v1/crawl-venues',
    body := '{"all": true}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY')
    ),
    timeout_milliseconds := 60000
  );
  $$
);
