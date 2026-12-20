# Headlines

A personal news page. GitHub fetches the feeds in `feeds.json` on a schedule (GitHub runs it every 15 to 60 minutes) and publishes the result with GitHub Pages.

- **Change tabs or sources:** edit `feeds.json`. Saving the file rebuilds the page.
- **Change the local area:** edit `default_city` in `feeds.json`.
- **Update now:** Actions > Update headlines > Run workflow.
- **See which sources failed:** open the latest run under Actions and look at "Fetch feeds and build the page".

One-time setup: Settings > Pages > Source > GitHub Actions.
