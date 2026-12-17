// What a reviewer can see wrong in a studio photo (recorded per result; drives the flaw statistics).
export const FLAWS: [string, string][] = [
  ["missing_part", "Part of the vehicle missing (mirror, antenna, wheel, spoiler…)"],
  ["background_on_vehicle", "Old background left attached to the vehicle"],
  ["window_old_background", "Old background visible through windows"],
  ["halo", "Light/dark outline (halo) around the vehicle"],
  ["rough_edges", "Jagged or blurry edges"],
  ["floating", "Vehicle looks like it floats (weak ground contact)"],
  ["shadow_wrong", "Shadow too dark, too light, wrong shape or direction"],
  ["perspective", "Floor/horizon does not match the camera angle"],
  ["reflection_wrong", "Floor reflection looks wrong"],
  ["extra_object", "Extra object kept (person, other car, sign, pole)"],
  ["cut_off", "Vehicle cut off by the frame"],
  ["lighting_mismatch", "Vehicle lighting does not suit the studio"],
  ["watermark", "Watermark (sandbox)"],
  ["vehicle_altered", "Vehicle itself looks altered"],
];
