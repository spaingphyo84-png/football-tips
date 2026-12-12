import { normalizeTeamName, teamNameSimilarity } from '../src/utils/teamMatch';

describe('fuzzy team-name matching', () => {
  it('strips common club abbreviations and punctuation', () => {
    expect(normalizeTeamName('FC Barcelona')).toBe('barcelona');
    expect(normalizeTeamName('SC Freiburg')).toBe('freiburg');
    expect(normalizeTeamName('AS Roma')).toBe('roma');
    expect(normalizeTeamName('Al-Hilal')).toBe('hilal');
    expect(normalizeTeamName('Al Hilal Saudi FC')).toBe('hilal saudi');
  });

  it('normalizes common abbreviations and provider spellings', () => {
    expect(teamNameSimilarity('Manchester United', 'Man Utd')).toBe(1);
    expect(teamNameSimilarity('Tottenham Hotspur', 'Spurs')).toBeGreaterThan(0.8);
    expect(teamNameSimilarity('Paris Saint-Germain', 'PSG')).toBe(1);
    expect(teamNameSimilarity('Bayern Munich', 'Bayern München')).toBe(1);
    expect(teamNameSimilarity('Atletico Madrid', 'Atlético de Madrid')).toBe(1);
    expect(teamNameSimilarity('Al-Hilal', 'Al Hilal')).toBe(1);
    expect(teamNameSimilarity('Shan United', 'Shan Utd')).toBe(1);
  });

  it('scores genuinely different clubs low', () => {
    expect(teamNameSimilarity('Yangon United', 'Shan United')).toBeLessThan(0.58);
    expect(teamNameSimilarity('Manchester City', 'Manchester United')).toBeLessThan(0.58);
  });
});
