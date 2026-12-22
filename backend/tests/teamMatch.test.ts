import { canonicalFixtureKey, normalizeTeamName, teamNameSimilarity } from '../src/utils/teamMatch';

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

  it('strips club qualifiers and suffixes for canonical dedupe', () => {
    expect(normalizeTeamName('AFC Ajax')).toBe('ajax');
    expect(normalizeTeamName('CD Alavés')).toBe('alaves');
    expect(normalizeTeamName('Ipswich Town')).toBe('ipswich');
    expect(normalizeTeamName('Manchester City')).toBe('manchestercity');
    expect(normalizeTeamName('Manchester United')).toBe('manchesterunited');
  });

  it('resolves cross-provider naming drift to the exact same canonical match key', () => {
    expect(canonicalFixtureKey('Sporting Clube de Portugal', 'GD Estoril Praia'))
      .toBe(canonicalFixtureKey('Sporting CP', 'Estoril'));
    expect(canonicalFixtureKey('Sporting Clube de Portugal', 'GD Estoril Praia')).toBe('sporting|estoril');
    expect(canonicalFixtureKey('Manchester City', 'Liverpool FC'))
      .not.toBe(canonicalFixtureKey('Manchester United', 'Liverpool'));
  });
});
