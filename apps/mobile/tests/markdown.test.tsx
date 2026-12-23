import { fireEvent, render, screen } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import { Markdown } from '../src/ui/markdown';

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({})) }));

test('a reply shows without its marks, and a link opens on a tap', async () => {
  await render(
    <Markdown
      text={
        '# Lisbon\nTake **two** days.\n\n- [x] Book\n\n| Day | Plan |\n|---|---|\n| 1 | Alfama |\n\nSee [the map](https://example.com/map).'
      }
    />,
  );
  expect(screen.getByRole('header')).toHaveTextContent('Lisbon');
  expect(screen.getByText('Take two days.')).toBeTruthy();
  expect(screen.getByText('Alfama')).toBeTruthy();
  expect(screen.queryByText(/\*\*|\| ?-|\[x\]/)).toBeNull();
  await fireEvent.press(screen.getByRole('link', { name: 'the map' }));
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://example.com/map');
});
