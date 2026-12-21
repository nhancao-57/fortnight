# Fortnight payroll communications

This review covers the browser app and its Humanforce roster function. It used sample data and intercepted requests. It did not inspect the live hosting configuration, production records or deployed Supabase policies.

## What leaves the browser

| Destination | Data sent | Controls |
| --- | --- | --- |
| Supabase Auth | Sign-in email and password, session and refresh tokens | The browser requires a secure context. The client rejects requests outside the configured HTTPS origin and refuses redirects. |
| Supabase data API | Payroll records, settings, report filters and changes | Requests omit cookies and referrers and bypass the browser HTTP cache. The app checks the owner of returned rows. Server-side access control remains essential. |
| Tax estimate function | Financial year, gross income and estimated withholding | The SDK sends these values in a POST body. |
| Humanforce roster function | Private calendar URL and the signed-in session | The app checks the calendar URL before sending it. The function verifies the session separately and sends only a calendar request to Humanforce. Each calendar redirect goes through the hostname and HTTPS checks again. |

The SDK uses a [Supabase publishable key](https://supabase.com/docs/guides/getting-started/api-keys). Keep server secrets out of the browser. A compatibility retry can put the publishable key in the URL after a specific missing-key response on a known data route. Session tokens remain in headers. Request URLs can contain filter values such as account and record IDs. Avoid logging full URLs, authorization headers, calendar links or request bodies.

## Deployment and maintenance

- Deploy the whole `fortnight/` directory including `vendor/` on a dedicated HTTPS origin. Redirect HTTP at the host. An insecure page can be modified before its JavaScript runs.
- Set the HTTP response header `Content-Security-Policy: frame-ancestors 'none'` on the host to prevent framing. The [frame-ancestors directive](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors) requires a response header. Keep the document's existing policy in place.
- Deploy the updated `humanforce-roster` function separately. Use the project's HTTPS URL in production. The local development exceptions for HTTP are loopback and the Kong container.
- Keep the project origin in the HTML policy and `wage-sync.js` in sync. Review the pinned SDK for updates. The local file is the unmodified `dist/umd/supabase.js` from `@supabase/supabase-js@2.120.1` with its licence alongside it. When upgrading, verify the npm package, update the filename and [integrity digest](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Subresource_Integrity), then run the tests and check sign-in, reports, save and sign-out.

## Device privacy

The SDK persists the login in browser storage. The Humanforce link is stored on this device until disconnect, sign-out or an account change. Unsynced edits and a copy of their original payroll records can remain in tab storage after sign-out for recovery. Sync before signing out on a shared device. JSON backup files contain readable payroll data.

[Browser storage](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#local-storage) is accessible to scripts on the same origin. The local SDK and content policy reduce exposure, but cannot protect data from a compromised host or device.
