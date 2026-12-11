# Metadata fixture provenance

- `greenhouse-ordergroove.json` and `ashby-lyzr.json` retain only fields consumed by the clients from the public HTTP 200 responses for scope R31 jobs 3 and 1.
- `workday-job-6-unavailable.json` retains the status from the public CXS response for R31 job 6. The endpoint returned HTTP 404.
- `workday-live.json` retains only the fields consumed by the client from a public HTTP 200 response for `Software-Development-Engineer_JR-0110727` on the same career site. It replaces job 6, whose posting is gone.
