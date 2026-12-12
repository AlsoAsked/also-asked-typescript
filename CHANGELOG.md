# Changelog

All notable changes to this project that its users need to know about are documented in this file. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.1] - 2026-12-12

### Fixed

- An error for a call whose last attempt got no response, such as an `APITimeoutError` after a `500`, now carries the
  last request ID the call saw in `requestId`, as its doc comment says, instead of `undefined`. So does the
  `APITimeoutError` of a call that a deadline ends.

## [1.0.0] - 2026-12-11

### Added

- Initial release.
