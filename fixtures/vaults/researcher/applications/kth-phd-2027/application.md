---
type: Application
title: "KTH PhD in Language Technology, 2027"
kind: university
deadline: 2027-01-15
portal: "https://kth.example/apply"
status: preparing
requirements:
  - need: "Master transcript"
    check: {type: Document, kind: transcript}
  - need: "TOEFL iBT 100 or higher, valid on the deadline"
    check: {type: TestScore, test: toefl-ibt, field: overall, gte: 100, valid_on: deadline}
  - need: "Two recommendation letters"
    check: {type: Letter, for: this, status: received, count_gte: 2}
---
## Plan

Ask Prof. Lindqvist first.
