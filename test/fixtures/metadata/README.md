# Metadata fixture provenance

- `greenhouse-ordergroove.json` and `ashby-lyzr.json` retain only fields consumed by the clients from the public HTTP 200 responses for scope R31 jobs 3 and 1.
- `workday-job-6-unavailable.json` retains the status from the public CXS response for R31 job 6. The endpoint returned HTTP 404.
- `workday-representative.json` contains synthetic values in the [observed CXS response shape](https://jobseq.eqsuite.com/JobPost/View/6a7b86703ee7ec00019d1fec/engineer-ii-ms-t?lic=2026&uid=36709). It exercises successful parsing using the job 6 URL.
