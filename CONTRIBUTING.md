# Contributing to Hana

Thanks for taking an interest in Hana. This document explains what kind of
contribution is useful here, and — just as importantly — what isn't, so nobody
spends time on work that won't be merged.

## Bug reports and feature requests are very welcome

These are the most valuable thing you can send.

- **[Report a bug](../../issues)** — what you did, what you expected, what
  happened instead. The module name, your operating system, and the Hana
  version from the About screen make a report far easier to act on. If a
  network condition triggered it, describing that condition is usually the
  most useful part.
- **[Request a feature](../../issues)** — describe the problem you're trying to
  solve rather than a specific implementation. Problems tend to have better
  solutions than the first one that comes to mind.

Hana is a diagnostic tool, so "it reported something that wasn't true" is
always worth raising, even if you're unsure. Several real bugs have been found
exactly that way.

## Pull requests are generally not accepted

This is deliberate, and it isn't a judgement on your code.

Hana is maintained under single authorship. Keeping it that way means the
project can change its licensing in future without having to track down past
contributors for permission — an option that quietly disappears the first time
outside code is merged. It also keeps responsibility for a tool people run
against their own networks in one place.

So please **open an issue before writing any code.** If a change is a good fit,
it'll be discussed there and implemented in the normal course of work, and the
issue will credit you for raising it.

Unsolicited pull requests will usually be closed with a pointer back to this
file. That isn't meant unkindly — it's why this document exists.

## Security issues

Please do **not** open a public issue for a security problem. See
[SECURITY.md](SECURITY.md) for how to report one privately.

## Licence

Hana is released under the [GNU GPL v3](LICENSE).
