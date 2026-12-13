document.getElementById('go').addEventListener('click', function () {
  var out = document.getElementById('out');
  out.textContent = 'You typed: ' + (document.getElementById('input').value || '(nothing)');
  out.hidden = false;
});
