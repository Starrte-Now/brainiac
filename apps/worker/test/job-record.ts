function unexpected(): never {
  throw new Error("Unexpected job operation");
}

export const jobRecord = {
  installIndex: unexpected,
  installFile: unexpected,
  installLookup: unexpected,
  installLink: unexpected,
  installProfile: unexpected,
  installReminders: unexpected,
  returnReminders: unexpected,
  projectTold: unexpected,
};
