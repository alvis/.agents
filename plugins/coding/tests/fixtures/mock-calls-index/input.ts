it('records', () => {
  expect(log.mock.calls[0]).toEqual(['x']);
});
