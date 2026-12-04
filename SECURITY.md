# Security

Please report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on
this repository. Don't open a public issue. You'll get an answer within a week.

In scope: anything that lets a request through the proxy do more than its signature allows,
reach a host other than the bucket's endpoint, read another app's bucket from an app's origin,
render a stored file as a page on the proxy's host, or leak a signed URL.

Out of scope: what the storage itself accepts for a valid signature, and denial of service by
volume, which the rate limit in front of the proxy handles.
