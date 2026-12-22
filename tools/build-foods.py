"""Trims USDA's FNDDS (survey foods) JSON into data/generic.json, plus the SR Legacy foods picked in tools/pantry.txt.
Usage: python3 tools/build-foods.py surveyDownload.json FoodData_Central_sr_legacy_food_json_2018-04.json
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

# Cooking ingredients and uncooked foods. Every line of pantry.txt must name exactly one USDA record.
plain = lambda text: re.sub(r"\s*\(Includes foods for USDA's Food Distribution Program\)", '', text)
legacy = {plain(f['description']): f for f in json.load(open(sys.argv[2]))['SRLegacyFoods']}
taken = {r[1].lower() for r in rows}
part = {0.25: '1/4', 0.33: '1/3', 0.5: '1/2', 0.75: '3/4'}
for line in open('tools/pantry.txt', encoding='utf-8'):
    if line.startswith('#') or not line.strip():
        continue
    label, key = (x.strip() for x in line.split(' = ', 1))
    f = legacy[key]
    assert label.lower() not in taken, label
    got = {n['nutrient']['number']: n.get('amount') for n in f['foodNutrients']}
    values = [None if got.get(k) is None else (round(got[k], d) if d else round(got[k])) for k, d in FIELDS]
    # Sugar and fiber are parts of carbs, so a food without carbs has none.
    if values[2] == 0:
        values[4] = values[4] or 0
        values[5] = values[5] or 0
    portions = []
    for p in sorted(f['foodPortions'], key=lambda p: p['sequenceNumber']):
        unit = p.get('modifier') or p['measureUnit']['name']
        n = p.get('amount') or p.get('value') or 1
        if p['gramWeight'] > 0 and not re.match(r'package|undetermined|container', unit):
            portions.append([f"{part.get(n, f'{n:g}')} {unit}", p['gramWeight']])
    # Seasonings are measured in teaspoons.
    portions.sort(key=lambda p: not (p[0].startswith('1 tsp') and key.startswith(('Spices', 'Salt', 'Leavening', 'Seasoning', 'Vanilla'))))
    rows.append([f['fdcId'], label, values, portions])
json.dump(rows, open('data/generic.json', 'w'), separators=(',', ':'), ensure_ascii=False)
print(len(rows), 'foods')
