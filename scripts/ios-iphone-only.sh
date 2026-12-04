#!/bin/sh
# The mobile UI is phone-width only: ship Maqto as an iPhone app (iPad runs it in iPhone mode).
# Run after `tauri ios init`, which regenerates src-tauri/gen/apple with iPhone+iPad.
set -e
cd "$(dirname "$0")/../src-tauri/gen/apple"
grep -q 'TARGETED_DEVICE_FAMILY: 1' project.yml || sed -i.bak 's/^        ENABLE_BITCODE: false$/        ENABLE_BITCODE: false\n        TARGETED_DEVICE_FAMILY: 1/' project.yml
sed -i.bak 's/TARGETED_DEVICE_FAMILY = "1,2";/TARGETED_DEVICE_FAMILY = 1;/' ./*.xcodeproj/project.pbxproj
rm -f project.yml.bak ./*.xcodeproj/project.pbxproj.bak
grep -c 'TARGETED_DEVICE_FAMILY = 1;' ./*.xcodeproj/project.pbxproj
