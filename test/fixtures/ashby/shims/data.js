// Sanitized form definition, modeled on the Lyzr posting [36][38]: all values are synthetic.
window.__appData = {
  organization: { name: 'Fixture Co' },
  posting: { id: '00000000-0000-4000-8000-000000000001', title: 'Example Engineer' },
  form: {
    fields: [
      { path: '_systemfield_name', title: 'Name', type: 'String', required: true },
      { path: '_systemfield_email', title: 'Email', type: 'Email', required: true },
      { path: 'phone', title: 'Phone', type: 'Phone', required: true },
      { path: '_systemfield_resume', title: 'Resume', type: 'File', required: true },
      { path: '_systemfield_location', title: 'Current location', type: 'Location', required: false },
      { path: 'linkedin', title: 'LinkedIn Profile', type: 'String', required: false },
      { path: 'authorized', title: 'Are you legally authorized to work in the United States?', type: 'Boolean', required: true },
      { path: 'sponsorship', title: 'Will you now or in the future require sponsorship?', type: 'Boolean', required: true },
      { path: 'pronouns', title: 'Pronouns', type: 'ValueSelect', required: false, options: ['He/him', 'She/her', 'They/them'] },
      { path: 'why', title: 'Why do you want to work here?', type: 'LongText', required: true },
      { path: 'languages', title: 'Which languages do you work in?', type: 'MultiValueSelect', required: false, options: ['TypeScript', 'Go', 'Rust'] },
      { path: 'hobby', title: 'Favorite hobby', type: 'String', required: false },
    ],
    eeo: [
      { path: 'eeo_gender', title: 'Gender', type: 'ValueSelectDropdown', required: false, options: ['Male', 'Female', 'Non-binary', 'Decline to self-identify'] },
      { path: 'eeo_race', title: 'Race', type: 'ValueSelectDropdown', required: false, options: ['Asian', 'Black or African American', 'White', 'Two or more races', 'Decline to self-identify'] },
      { path: 'eeo_hispanic', title: 'Are you Hispanic/Latino?', type: 'ValueSelect', required: false, options: ['Yes', 'No', 'Decline to self-identify'] },
      { path: 'eeo_veteran', title: 'Veteran status', type: 'ValueSelectDropdown', required: false, options: ['I am a protected veteran', 'I am not a protected veteran', 'I decline to self-identify'] },
      { path: 'eeo_disability', title: 'Disability status', type: 'ValueSelect', required: false, options: ['Yes, I have a disability', 'No, I do not have a disability', 'I do not want to answer'] },
    ],
  },
};
