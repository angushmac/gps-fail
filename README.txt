GPS FAIL v5.7: airfield data files
==================================

Two formats are read by Airfields > Import. Use the JSON one if you can.

JSON  (gps-fail-airfields/1)           see airfields_template.json
CSV   (header row, comma separated)    see airfields_template.csv

Rules
- UTF-8 text. Decimal points, not commas.
- Latitude/longitude: decimal degrees. South and West are NEGATIVE.
- Elevation: feet above mean sea level.
- Frequencies: MHz as TEXT with 3 decimals, e.g. "118.105". Spreadsheet programs
  (Excel) drop trailing zeros from numbers (122.800 becomes 122.8), so keep that column
  as Text, or use the JSON format. Values outside 108-137 MHz are ignored.
- Frequency types: TWR, APP, RAD, AFIS, A/G, CTAF, INFO. The one used for the radio call
  is the first of: TWR, AFIS, A/G, CTAF, INFO, APP, RAD. Up to three are shown on screen.
- category: civil, mil, private or heli. Private and heli fields are not suggested
  automatically when GPS fails (you can still choose them yourself).
- ppr: true/false (CSV: yes/no).
- The "dataset" name is how the app keeps files apart. Importing a file replaces ONLY the
  airfields of the dataset with the same name.

Precedence when the same code appears more than once
  1. airfields you added or edited yourself in the app   (never overwritten)
  2. curated datasets (JSON, or CSV with a dataset column)
  3. plain imports (e.g. OurAirports airports.csv)

Every import first saves a snapshot: Airfields > "Undo last import".

File name suggestion:  airfields_<dataset>_<YYYY-MM-DD>.json   e.g. airfields_uk-diversion_2026-12-03.json
Remove  "template": true  from the template, and rename the dataset, before importing.

Where to put the file
- iPhone/iPad: in the Files app (iCloud Drive or On My iPhone, e.g. a folder named GPS FAIL).
  AirDrop or e-mail the file to yourself and choose "Save to Files". Then in the app:
  Airfields > Choose File. Do this inside the Home Screen app, not in a Safari tab: they
  keep SEPARATE storage.
- Android: Downloads, or Documents/GPSFAIL, or Google Drive; choose it with the same button.
- The app cannot read a folder by itself: you pick the file each time.

Please verify every frequency, elevation and status against the current official
publication before relying on it. This data is an aid only.
