"""Trims USDA's FNDDS (survey foods) JSON into data/generic.json.
Usage: python3 tools/build-foods.py surveyDownload.json
Download: https://fdc.nal.usda.gov/download-datasets
Each row: [fdcId, name, nutrients per 100 g in FIELDS order, [[portion, grams], ...]]
"""
import json, math, re, sys

# Order must match GENERIC_FIELDS in diary.js: USDA nutrient number, decimals kept.
FIELDS = [('208', 0), ('203', 1), ('205', 1), ('204', 1), ('291', 1), ('269', 1), ('606', 1),
          ('307', 0), ('306', 0), ('301', 0), ('303', 2), ('328', 1), ('262', 0)]
SKIP = re.compile(r'infant|baby|human milk|formula, prepared', re.I)

def name(text):
    text = re.sub(r',? NFS\b', ' (general)', text)
    return re.sub(r'\bNS as to\b', 'unspecified', text)

rows = []
for f in json.load(open(sys.argv[1]))['SurveyFoods']:
    group = f['wweiaFoodCategory']['wweiaFoodCategoryDescription']
    got = {n['nutrient']['number']: n.get('amount') for n in f['foodNutrients']}
    if SKIP.search(group) or got.get('208') is None:
        continue
    values = [None if got.get(k) is None else (round(got[k], d) if d else round(got[k])) for k, d in FIELDS]
    portions = [[re.sub(r',? NFS\b|\s*\(NFS\)', '', p['portionDescription']), p['gramWeight']]
                for p in sorted(f['foodPortions'], key=lambda p: p['sequenceNumber'])
                if p['gramWeight'] > 0 and not re.match(r'Quantity not|Guideline|1 oz yields', p['portionDescription'])]
    # USDA's typical amount picks which portion is offered first.
    usual = next((p['gramWeight'] for p in f['foodPortions'] if p['portionDescription'] == 'Quantity not specified'), 0)
    if portions and usual > 0:
        portions.insert(0, portions.pop(min(range(len(portions)), key=lambda i: abs(math.log(portions[i][1] / usual)))))
    rows.append([f['fdcId'], name(f['description']), values, portions])
json.dump(rows, open('data/generic.json', 'w'), separators=(',', ':'), ensure_ascii=False)
print(len(rows), 'foods')
